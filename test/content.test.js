'use strict'
// The inbox feed's content(id) (docs/design.md, "Full conversations for other plugins"): the newest 20
// messages of the conversation cut at the item's rev, the person's own marked self, the newest message's
// pictures as checked and copied bytes, the caps and the cut, every null (unknown id, an alert group,
// signed out, blocked, backing off, a 429, busy, past the deadline, the setting off, behind the feed, no
// words), and the setting's features() and sync. The example organisation of fakes.js only.
const test = require('node:test')
const assert = require('node:assert/strict')
const host = require('../dist/host')
const { revWindow, conversationParts, fitParts, CAPS } = require('../dist/lib/content')
const { createLimiter, CONTENT_LIMIT } = require('../dist/lib/limit')
const { fakeGoogle, fakeOAuth, fakeCtx, fakeTriage, tokens, fixture, json, msg, ago, picture, wholePicture, world, NOW, S, U } = require('./fakes')
const { isWhole } = require('../dist/lib/images')

const CLIENT_FILE = JSON.stringify(fixture('client_secret.json'))
const T1 = `${S.team}/threads/T1`
const PROJECT = { alertBots: ['Grafana'] }

function boot(opts = {}) {
  const reg = tokens()
  const google = fakeGoogle({ tokens: reg, ...(opts.google || {}) })
  const ctx = fakeCtx({ project: { ...PROJECT, ...(opts.project || {}) }, oauth: fakeOAuth(reg), triage: fakeTriage() })
  const h = host._start(ctx, { setInterval: () => 0, clearInterval: () => {}, fetch: google.fetch, now: opts.now || (() => NOW), setTimeout: () => 0, clearTimeout: () => {}, cliWaitMs: 3000, imageWaitMs: 0, ...(opts.contentWaitMs ? { contentWaitMs: opts.contentWaitMs } : {}) })
  // As another plugin's handle calls it: arguments and results structured-cloned.
  const call = async (method, ...args) => structuredClone(await ctx.provided['inbox-feed'][method](...structuredClone(args)))
  return { ctx, h, google, call, content: (id) => call('content', id) }
}

async function until(fn, ms = 2000) {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 5))
  }
}

async function signedIn(opts) {
  const b = boot(opts)
  await b.h.ready
  await b.ctx.sendPanel({ type: 'client', text: CLIENT_FILE })
  await b.ctx.sendPanel({ type: 'signIn' })
  await until(() => b.h.S.state && b.h.S.state.lastPoll)
  for (let i = 0; i < 5; i++) {
    await b.h.S.polling
    await b.h.S.classifying
    await new Promise((r) => setTimeout(r, 2))
  }
  return b
}

const itemOf = async (b, id) => (await b.call('snapshot')).items.find((i) => i.id === id)
const messageCalls = (b, n) => b.google.calls.slice(n).filter((c) => /\/messages$/.test(c.path))

test('features: content by default, none with the setting off; content is a method of the provider', async () => {
  const b = boot()
  assert.deepEqual(await b.call('features'), ['content'])
  assert.deepEqual(Object.keys(b.ctx.provided['inbox-feed']).sort(), ['act', 'content', 'describe', 'features', 'snapshot'])
  await b.h.stop()
  const off = boot({ project: { shareFullItems: false } })
  assert.deepEqual(await off.call('features'), [])
  await off.h.stop()
})

test('a DM: its messages oldest first, the person\'s own marked self, the rev the feed told, the newest message\'s picture copied', async () => {
  const b = await signedIn()
  b.google.world.media['RES-A1'] = wholePicture('png', 80)
  const item = await itemOf(b, S.dm)
  const n = b.google.calls.length
  const c = await b.content(S.dm)
  assert.equal(c.rev, item.rev)
  assert.deepEqual(c.parts.map((p) => [p.from, p.self === true]), [['you', true], ['Ann Example', false]])
  assert.match(c.parts[1].text, /\*deploy\* of example\.com/)
  assert.match(c.parts[1].text, /Attachments: deploy\.png/)
  assert.ok(c.parts[0].time < c.parts[1].time)
  assert.equal(c.images.length, 1)
  const [img] = c.images
  assert.equal(img.mime, 'image/png')
  assert.equal(img.name, 'deploy.png')
  assert.ok(img.bytes instanceof Uint8Array)
  assert.equal(img.bytes.byteLength, 80)
  assert.equal(img.bytes.buffer.byteLength, 80, 'its own buffer, not a view on the pool')
  const reads = messageCalls(b, n)
  assert.equal(reads.length, 1)
  assert.equal(new URL(reads[0].url).searchParams.get('pageSize'), '20')
  assert.equal(b.h.S.error, null)
  await b.h.stop()
})

test('a thread: only its messages, through the thread filter', async () => {
  const b = await signedIn()
  const n = b.google.calls.length
  const c = await b.content(T1)
  assert.deepEqual(c.parts.map((p) => p.from), ['Bob Example', 'Cat Example'])
  assert.match(c.parts[0].text, /Release plan for Friday @you/)
  assert.ok(!('images' in c))
  assert.equal(new URL(messageCalls(b, n)[0].url).searchParams.get('filter'), `thread.name = ${T1}`)
  await b.h.stop()
})

test('rev: the person\'s own later reply stays, a newer message from someone else is left out, the rev\'s message gone is null', async () => {
  const b = await signedIn()
  const item = await itemOf(b, S.dm)
  const list = b.google.world.messages[S.dm]
  list.push(msg(S.dm, 'D3', { from: U.me, at: ago(5), text: 'On it' }))
  const c = await b.content(S.dm)
  assert.deepEqual(c.parts.map((p) => p.text.split('\n')[0]).slice(-1), ['On it'])
  assert.equal(c.parts[2].self, true)
  list.push(msg(S.dm, 'D4', { from: U.ann, at: ago(2), text: 'Thanks!' }))
  const d = await b.content(S.dm)
  assert.equal(d.rev, item.rev, 'still the rev the feed told')
  assert.deepEqual(d.parts.map((p) => p.text.split('\n')[0]).slice(1), [c.parts[1].text.split('\n')[0], 'On it'], "Ann's newer message left out")
  b.google.world.messages[S.dm] = list.filter((m) => !m.name.endsWith('/D2') && !m.name.endsWith('/D4'))
  assert.equal(await b.content(S.dm), null, 'the rev\'s message is not among those read')
  await b.h.stop()
})

test('null: an unknown id, an alert group, not a string, signed out, blocked, backing off, the setting off', async () => {
  const out = boot()
  assert.equal(await out.content(S.dm), null, 'not signed in')
  await out.h.stop()
  const b = await signedIn()
  assert.equal(await b.content('spaces/NOPE'), null)
  assert.equal(await b.content('alert:Grafana'), null)
  assert.equal(await b.content(7), null)
  b.h.S.backoffMinutes = 4
  assert.equal(await b.content(S.dm), null)
  b.h.S.backoffMinutes = 0
  b.h.S.blocked = 'a personal account'
  assert.equal(await b.content(S.dm), null)
  b.h.S.blocked = null
  assert.ok(await b.content(S.dm))
  await b.h.stop()
})

test('a 429 on a content read: null, no read again before Retry-After, the poll state untouched', async () => {
  let t = NOW
  let limited = false
  const routes = (u) => (limited && u.pathname === `/v1/${S.dm}/messages` ? json({ error: { code: 429, message: 'Resource has been exhausted' } }, 429, { 'retry-after': '30' }) : undefined)
  const b = await signedIn({ google: { routes }, now: () => t })
  limited = true
  assert.equal(await b.content(S.dm), null)
  assert.equal(b.h.S.backoffMinutes, 0)
  assert.equal(b.h.S.error, null)
  limited = false
  const n = b.google.calls.length
  t += 20000
  assert.equal(await b.content(S.dm), null, 'within Retry-After')
  assert.equal(b.google.calls.length, n, 'no request')
  t += 11000
  assert.ok(await b.content(S.dm))
  await b.h.stop()
})

test('one at a time and 30 a minute, nothing queued: past it null', async () => {
  let release
  let slow = false
  const routes = async (u) => {
    if (slow && u.pathname === `/v1/${S.dm}/messages`) await new Promise((r) => (release = r))
    return undefined
  }
  const b = await signedIn({ google: { routes } })
  slow = true
  const first = b.content(S.dm)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(await b.content(S.dm), null, 'busy')
  release()
  assert.ok(await first)
  slow = false
  for (let i = 0; i < 29; i++) assert.ok(await b.content(S.dm), `call ${i + 2}`)
  assert.equal(await b.content(S.dm), null, 'too many a minute')
  await b.h.stop()
})

test('past the deadline: null, and the next call runs', async () => {
  let hang = false // the poll reads the DM too: hang only the content read
  const routes = async (u, init) => {
    if (hang && u.pathname === `/v1/${S.dm}/messages`) await new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
    return undefined
  }
  const b = await signedIn({ google: { routes }, contentWaitMs: 50 })
  hang = true
  const t0 = Date.now()
  assert.equal(await b.content(S.dm), null)
  assert.ok(Date.now() - t0 < 1000)
  hang = false
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(await b.content(S.dm), 'the aborted read freed the slot')
  await b.h.stop()
})

test('a thread the feed keeps at its root (a plain reply in an unfollowed thread is not new): the root answers, the reply left out', async () => {
  const w = world()
  w.messages[S.team].push(msg(S.team, 'T2R1', { from: U.bob, at: ago(12), text: 'Sure', thread: 'T2', reply: true }))
  const b = await signedIn({ google: { world: w } })
  const id = `${S.team}/threads/T2`
  const item = await itemOf(b, id)
  assert.equal(item.rev, `${S.team}/messages/T2.T2`, 'the feed keeps the root as the rev')
  const c = await b.content(id)
  assert.equal(c.rev, item.rev)
  assert.deepEqual(c.parts.map((p) => p.text), ['Lunch at noon?'])
  await b.h.stop()
})

test('only deleted messages: an answer with no parts (nothing to read), not null', async () => {
  const b = await signedIn()
  const item = await itemOf(b, S.dm)
  for (const m of b.google.world.messages[S.dm]) m.deleteTime = ago(1)
  assert.deepEqual(await b.content(S.dm), { rev: item.rev, parts: [] })
  await b.h.stop()
})

test('pictures checked at both ends: a truncated one is dropped alone', async () => {
  const w = world()
  const d2 = w.messages[S.dm][1]
  d2.attachment = ['png', 'jpeg', 'gif', 'png'].map((t, i) => ({ name: `${S.dm}/messages/D2/attachments/Q${i}`, contentName: `q${i}.${t}`, contentType: `image/${t}`, source: 'UPLOADED_CONTENT', attachmentDataRef: { resourceName: `RES-Q${i}` } }))
  w.media['RES-Q0'] = wholePicture('png', 120)
  w.media['RES-Q1'] = wholePicture('jpeg', 120).subarray(0, 110)
  w.media['RES-Q2'] = wholePicture('gif', 120)
  w.media['RES-Q3'] = picture('png', 120)
  const b = await signedIn({ google: { world: w } })
  const c = await b.content(S.dm)
  assert.deepEqual(c.images.map((i) => i.name).sort(), ['q0.png', 'q2.gif'])
  for (const t of ['png', 'jpeg', 'gif', 'webp']) assert.ok(isWhole(wholePicture(t, 100)), t)
  for (const t of ['png', 'jpeg', 'gif']) assert.ok(!isWhole(picture(t, 100)), `${t} without its end`)
  assert.ok(!isWhole(wholePicture('webp', 100).subarray(0, 90)), 'webp shorter than its RIFF size')
  await b.h.stop()
})

test('a bad picture is dropped alone: the text still comes', async () => {
  const b = await signedIn()
  b.google.world.media['RES-A1'] = Buffer.from('not a picture, only some text here')
  // The window's image cache may hold it from no open yet; the content read downloads it.
  const c = await b.content(S.dm)
  assert.ok(c.parts.length)
  assert.ok(!('images' in c))
  await b.h.stop()
})

test('the setting: off answers null and leaves features; a change forces a sync, another setting does not', async () => {
  const b = await signedIn()
  const syncs = () => b.ctx.emitted.filter((e) => e.name === 'inbox-feed' && e.event === 'sync').length
  const s0 = syncs()
  await b.ctx.changeSettings({ ...PROJECT, shareFullItems: false })
  assert.equal(syncs(), s0 + 1)
  assert.deepEqual(await b.call('features'), [])
  assert.equal(await b.content(S.dm), null)
  await b.ctx.changeSettings({ ...PROJECT, shareFullItems: false, rowsPerLane: 12 })
  assert.equal(syncs(), s0 + 1, 'no sync for another setting (the state is the same)')
  await b.ctx.changeSettings({ ...PROJECT, shareFullItems: true, rowsPerLane: 12 })
  assert.equal(syncs(), s0 + 2)
  assert.deepEqual(await b.call('features'), ['content'])
  await b.h.stop()
})

// ---- the pure parts ----

const raw = (id, o = {}) => ({ name: `spaces/X/messages/${id}`, createTime: o.at || ago(100 - Number(String(id).replace(/\D/g, '') || 0)), sender: { name: o.from || U.ann, type: 'HUMAN' }, text: o.text === undefined ? `text ${id}` : o.text, ...(o.deleted ? { deleteTime: ago(1) } : {}) })
const opts = { senderOf: (r) => (r.sender.name === U.me ? 'you' : 'Ann Example'), nameOf: () => '', me: U.me, mine: (r) => r.sender.name === U.me }

test('caps: a message 2,500, at most 50,000 in all with the first kept; from at most 120; deleted and empty left out', () => {
  const msgs = Array.from({ length: 22 }, (_, i) => raw(i + 1, { text: 'x'.repeat(3000) }))
  const parts = conversationParts(msgs, opts)
  for (const p of parts) assert.equal(p.text.length, CAPS.message)
  assert.ok(parts.reduce((s, p) => s + p.text.length, 0) <= CAPS.total)
  assert.equal(parts.length, 20, 'the first kept, the next oldest dropped')
  assert.equal(parts[0].time, conversationParts([msgs[0]], opts)[0].time)
  const long = conversationParts([raw(1)], { ...opts, senderOf: () => 'N'.repeat(300) })
  assert.equal(long[0].from.length, 120)
  assert.deepEqual(conversationParts([raw(1, { deleted: true }), raw(2, { text: '' })], opts), [], 'no words: the host answers null')
  const fit = fitParts([{ text: 'a'.repeat(20) }, { text: 'b'.repeat(20) }, { text: 'c'.repeat(20) }, { text: 'd'.repeat(20) }], 50)
  assert.deepEqual(fit.map((p) => p.text[0]), ['a', 'd'])
})

test('revWindow: oldest first, the rev message required, only the person\'s own after it', () => {
  const a = raw(1)
  const b = raw(2)
  const mine = raw(3, { from: U.me })
  assert.deepEqual(revWindow([mine, b, a], b.name, opts.mine).map((m) => m.name), [a.name, b.name, mine.name])
  assert.deepEqual(revWindow([raw(4), mine, b, a], b.name, opts.mine).map((m) => m.name), [a.name, b.name, mine.name], 'a newer message from someone else is left out')
  assert.equal(revWindow([a], b.name, opts.mine), null)
})

test('the content limit: 1 at a time, 30 a minute, nothing waits; refusals carry the chat prefix', async () => {
  assert.deepEqual({ ...CONTENT_LIMIT }, { concurrency: 1, perMinute: 30, queue: 0, what: 'full items', prefix: 'chat' })
  const l = createLimiter({ ...CONTENT_LIMIT, now: () => NOW })
  let release
  const first = l.run(() => new Promise((r) => (release = r)))
  await assert.rejects(l.run(async () => 1), /^Error: chat: busy/)
  release(7)
  assert.equal(await first, 7)
  const m = createLimiter({ ...CONTENT_LIMIT, now: () => NOW })
  for (let i = 0; i < 30; i++) await m.run(async () => i)
  await assert.rejects(m.run(async () => 0), /^Error: chat: too many/)
})

test('an Alerts-lane conversation (inside an alert group) is an item: its bot messages come, from "Name (bot)"', async () => {
  const b = await signedIn()
  assert.ok(await itemOf(b, S.alerts), 'the conversation of the group is a feed item')
  const c = await b.content(S.alerts)
  assert.deepEqual(c.parts.map((p) => p.from), ['Grafana (bot)', 'Grafana (bot)'])
  assert.match(c.parts[1].text, /node-2/)
  await b.h.stop()
})

test('pictures: the rev\'s message\'s (an own reply after it does not move them), at most 4 of one message', async () => {
  const w = world()
  const d2 = w.messages[S.dm][1]
  d2.attachment = Array.from({ length: 6 }, (_, i) => ({ name: `${S.dm}/messages/D2/attachments/P${i}`, contentName: `p${i}.png`, contentType: 'image/png', source: 'UPLOADED_CONTENT', attachmentDataRef: { resourceName: `RES-P${i}` } }))
  for (let i = 0; i < 6; i++) w.media[`RES-P${i}`] = wholePicture('png', 100 + i)
  const b = await signedIn({ google: { world: w } })
  const c = await b.content(S.dm)
  assert.equal(c.images.length, 4)
  b.google.world.messages[S.dm].push(msg(S.dm, 'D3', { from: U.me, at: ago(5), text: 'On it' }))
  const after = await b.content(S.dm)
  assert.equal(after.parts.length, 3)
  assert.equal(after.images.length, 4, 'still the pictures of the rev\'s message, not of the person\'s reply')
  await b.h.stop()
})

test('a 429 on a picture: the text still comes, and no content read before Retry-After', async () => {
  let t = NOW
  const b = await signedIn({ google: { fail: { media: { status: 429, body: { error: { code: 429, message: 'slow down' } } } } }, now: () => t })
  const c = await b.content(S.dm)
  assert.ok(c.parts.length && !('images' in c))
  const n = b.google.calls.length
  t += 30000
  assert.equal(await b.content(S.dm), null)
  assert.equal(b.google.calls.length, n)
  assert.equal(b.h.S.backoffMinutes, 0)
  await b.h.stop()
})

test('a thread longer than the 20 read: its opening message is read too (one oldest-first message) and is the first part', async () => {
  const w = world()
  // T1 was started by Bob @mentioning the person, so its replies count as new: 23 more of Cat's.
  for (let i = 2; i <= 24; i++) w.messages[S.team].push(msg(S.team, `T1R${i}`, { from: U.cat, at: ago(25 - i * 0.5), text: `reply ${i}`, thread: 'T1', reply: true }))
  const b = await signedIn({ google: { world: w } })
  const item = await itemOf(b, T1)
  assert.equal(item.rev, `${S.team}/messages/T1R24`)
  const n = b.google.calls.length
  const c = await b.content(T1)
  assert.equal(c.rev, item.rev)
  assert.match(c.parts[0].text, /^Release plan for Friday/, 'the opening, though it is not among the newest 20')
  assert.equal(c.parts.length, 21)
  assert.equal(c.parts[c.parts.length - 1].text, 'reply 24')
  const reads = messageCalls(b, n).map((x) => new URL(x.url).searchParams)
  assert.deepEqual(reads.map((p) => [p.get('pageSize'), p.get('orderBy')]), [['20', 'createTime desc'], ['1', 'createTime asc']])
  // A thread that fits: no second read.
  const m = b.google.calls.length
  await b.content(`${S.team}/threads/T2`)
  assert.equal(messageCalls(b, m).length, 1)
  await b.h.stop()
})


test('a failure logs a fixed category and the status, never the API body', async () => {
  let fail = false
  const routes = (u) => (fail && u.pathname.endsWith(`/${S.dm}/messages`) ? json({ error: { code: 500, message: 'SECRET-BODY from Google' } }, 500) : undefined)
  const b = await signedIn({ google: { routes } })
  fail = true
  assert.equal(await b.content(S.dm), null)
  const lines = b.ctx.logs.map((l) => l[1])
  assert.ok(!lines.some((l) => l.includes('SECRET-BODY')), lines.join('\n'))
  assert.ok(lines.some((l) => /^content of a conversation: [a-z]+ 500$/.test(l)), lines.join('\n'))
  await b.h.stop()
})

test('after a 429 on the names lookup, no picture is downloaded', async () => {
  const { createNames } = require('../dist/lib/names')
  let people429 = false
  const routes = (u) => (people429 && /people/.test(u.origin + u.pathname) ? json({ error: { code: 429, message: 'Resource has been exhausted', status: 'RESOURCE_EXHAUSTED' } }, 429) : undefined)
  const b = await signedIn({ google: { routes } })
  b.google.world.media['RES-A1'] = wholePicture('png', 80)
  b.h.S.names = createNames(null, () => NOW) // nobody named yet: the call looks the senders up
  people429 = true
  const n = b.google.calls.length
  const c = await b.content(S.dm)
  const after = b.google.calls.slice(n).map((x) => x.path)
  assert.ok(b.google.calls.slice(n).some((x) => /people/.test(x.origin + x.path)), `no people call: ${after.join(', ')}`)
  assert.ok(!after.some((p) => /media/.test(p)), `media asked after the 429: ${after.join(', ')}`)
  assert.ok(c === null || !c.images, 'no picture')
  await b.h.stop()
})

test('the rev is the one Inbox was last told: a view rebuilt to another rev answers null', async () => {
  const b = await signedIn()
  const told = await itemOf(b, S.dm)
  // The view moves on (a rebuild) before the feed's next event: its row now names another latest message.
  const row = b.h.S.feedRows.find((r) => r.id === S.dm) || b.h.S.feedRows.find((r) => r.conv && r.conv.space === S.dm)
  assert.ok(row, 'the DM row')
  row.conv.latest = { ...row.conv.latest, id: `${S.dm}/messages/D1` }
  const c = await b.content(S.dm)
  assert.equal(c, null, `answered rev ${c && c.rev}, told ${told.rev}`)
  await b.h.stop()
})

test('a stalled start holds no caller past the deadline, and only one takes the slot', async () => {
  const { fakeCtx: fc, fakeOAuth: fo, tokens: tk } = require('./fakes')
  const reg = tk()
  const google = fakeGoogle({ tokens: reg })
  const ctx = fc({ project: { ...PROJECT }, oauth: fo(reg), triage: fakeTriage() })
  let release
  const stall = new Promise((r) => (release = r))
  const get = ctx.storage.get.bind(ctx.storage)
  ctx.storage.get = async (k) => (k === 'ui' ? stall.then(() => get(k)) : get(k))
  const h = host._start(ctx, { setInterval: () => 0, clearInterval: () => {}, fetch: google.fetch, now: () => NOW, setTimeout: () => 0, clearTimeout: () => {}, cliWaitMs: 3000, imageWaitMs: 0, contentWaitMs: 50 })
  const content = ctx.provided['inbox-feed'].content
  const t0 = Date.now()
  const timeout = new Promise((r) => setTimeout(() => r('held'), 1000))
  const got = await Promise.race([Promise.all([content(S.dm), content(S.dm), content(S.dm)]), timeout])
  assert.deepEqual(got, [null, null, null])
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`)
  release()
  await h.ready
  await h.stop()
})

test('the call\'s requests are aborted once it answers', async () => {
  let sig = null
  const routes = (u, init) => {
    if (u.pathname.endsWith(`/${S.dm}/messages`)) sig = init.signal
    return undefined
  }
  const b = await signedIn({ google: { routes } })
  sig = null
  assert.ok(await b.content(S.dm))
  assert.ok(sig, 'the content read was seen')
  assert.equal(sig.aborted, true)
  await b.h.stop()
})

test('content reads the image cache but never writes it', async () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const b = await signedIn()
  b.google.world.media['RES-A1'] = wholePicture('png', 80)
  const c = await b.content(S.dm)
  assert.equal(c.images.length, 1)
  await new Promise((r) => setTimeout(r, 20))
  const dir = path.join(b.ctx.dataDir, 'images')
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], [])
  await b.h.stop()
})

test('refusals that need no state spend none of the limiter\'s starts', async () => {
  const b = await signedIn()
  for (let i = 0; i < 40; i++) assert.equal(await b.content('spaces/NOPE'), null)
  assert.ok(await b.content(S.dm), 'the 30 a minute are still there')
  await b.h.stop()
})

test('refusals that need state spend none of the limiter\'s starts once the state is loaded', async () => {
  const b = await signedIn()
  b.h.S.backoffMinutes = 5
  for (let i = 0; i < 30; i++) assert.equal(await b.content(S.dm), null)
  b.h.S.backoffMinutes = 0
  assert.ok(await b.content(S.dm), 'the recovered call reads')
  await b.h.stop()
})
