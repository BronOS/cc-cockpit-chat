'use strict'
// What the conversation window shows a copy of the page, by the access main gave it (kit init: owner, write or
// read) and the app's features for this copy (ccKit.features(): notes, ask). DOM-free: thread.js draws from it, and
// test/threadlogic.test.js checks it under node. A read guest gets no write control: no note editing, no note
// for Claude to type in, no Ask (the app gives a read guest no ccPanel.ask either), no selection actions.
// Fail closed: an access that is not one of the three is read.
;(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make()
  else root.threadLogic = make()
})(typeof self !== 'undefined' ? self : this, function () {
  const ACCESS = ['owner', 'write', 'read']

  /** The parts of the window for this copy. */
  function partsFor(init) {
    const access = init && ACCESS.includes(init.access) ? init.access : 'read'
    const f = (init && init.features) || {}
    const canWrite = access !== 'read'
    const notes = Boolean(f.notes)
    const ask = Boolean(f.ask) && canWrite
    const actions = []
    if (notes && canWrite) actions.push('note')
    if (ask) actions.push('ask')
    const tabs = ['details']
    if (ask) tabs.push('ask')
    return {
      access,
      notes, // the notes list (read-only for a read guest)
      canWrite, // edit, add and remove notes; type the note for Claude
      globalNote: notes, // the note for Claude: a read guest sees its text only
      ask,
      askContinue: ask && access === 'owner', // Continue in a tab: the owner's
      actions, // the selection menu's actions, in order
      tabs, // the side tabs, in order
    }
  }

  /** The side tab to open: the one main's init names when this copy has it, else the first. */
  function firstTab(parts, wanted) {
    return parts.tabs.includes(wanted) ? wanted : parts.tabs[0]
  }

  return { partsFor, firstTab, ACCESS }
})
