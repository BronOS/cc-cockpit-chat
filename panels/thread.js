/* global document, ccKit, ccPanel, threadLogic */
'use strict'
// The conversation window (Chat 0.4.0), on the cc-cockpit overlay kit (vendor/cc-kit). The host's makePage sends
// this copy its access and side tab (init), then the loading state, the conversation or the read's error:
// state { title, html, details, assets, about }, with html and details built by the host (dist/lib/document.js,
// fixed markup, every text escaped, a bot card's HTML through dist/lib/sanitize.js) and sanitized again by the
// kit's renderer, pictures as data: URLs by asset id. What this copy shows follows threadlogic.js. Notes, the
// note for Claude and Ask are the app's (ccPanel.notes / ccPanel.ask, undefined on an older app); Discuss with
// Claude is the toolbar's. A link click goes to the host (makePage opens only links of the document). No link to
// Chat (design).
const main = document.getElementById('main')
const side = document.getElementById('side')
let mounted = []
let init = { access: 'read', tab: 'details', features: ccKit.features() }

// ready: 'manual' on the overlay: the app's loader stays until the page has drawn the conversation (or its error).
let drawn = false
function drew() {
  if (drawn) return
  drawn = true
  if (typeof ccPanel.ready === 'function') ccPanel.ready()
}

function reset() {
  for (const m of mounted) m.destroy()
  mounted = []
  main.replaceChildren()
  side.replaceChildren()
}

function draw(s) {
  reset()
  if (!s || typeof s !== 'object' || typeof s.html !== 'string') return
  const parts = threadLogic.partsFor(init)
  if (typeof s.title === 'string' && s.title) document.title = s.title
  const assets = s.assets && typeof s.assets === 'object' ? s.assets : {}
  const asset = (id) => (Object.prototype.hasOwnProperty.call(assets, id) && typeof assets[id] === 'string' ? assets[id] : null)
  // Newest messages last: the window opens at the end.
  const doc = ccKit.renderDocument(main, { html: s.html }, { start: 'end', assets: asset })
  mounted.push(doc)

  const details = document.createElement('div')
  details.className = 'details'
  if (typeof s.details === 'string' && s.details) mounted.push(ccKit.renderDocument(details, { html: s.details }, { assets: asset }))
  let notes = null
  if (parts.notes) {
    notes = ccKit.mountNotes(details, { canWrite: parts.canWrite, rendered: doc })
    mounted.push(notes)
    if (parts.globalNote) mounted.push(ccKit.mountGlobalNote(details, { canWrite: parts.canWrite }))
  }
  const tabs = [{ id: 'details', label: 'Details', panel: details }]
  let ask = null
  if (parts.ask) {
    const pane = document.createElement('div')
    ask = ccKit.mountAsk(pane, { about: typeof s.about === 'string' ? s.about : '', canContinue: parts.askContinue })
    mounted.push(ask)
    if (ask.el) tabs.push({ id: 'ask', label: 'Ask', panel: pane })
    else ask = null
  }
  mounted.push(ccKit.mountSideTabs(side, { tabs, selected: threadLogic.firstTab(parts, init.tab) }))

  const actions = []
  for (const id of parts.actions) {
    if (id === 'note' && notes && notes.el) actions.push({ id, label: 'Note', run: (sel) => notes.compose(sel) })
    if (id === 'ask' && ask) actions.push({ id, label: 'Ask about this', run: (sel) => (ask.setQuote(sel.text), ask.focus()) })
  }
  if (actions.length) mounted.push(ccKit.mountSelectionMenu(doc, { actions }))
  drew()
}

ccKit.connect({
  init(info) {
    init = info
  },
  loading() {
    reset()
    const p = document.createElement('p')
    p.className = 'muted'
    p.textContent = 'Loading…'
    main.appendChild(p)
  },
  failed(f) {
    reset()
    mounted.push(ccKit.mountError(main, { message: f.message, retry: f.retry }))
    drew()
  },
  state: draw,
})
