'use strict'
// lib/files.js on its own: the attachments of a conversation with their refs, a sender's file name
// made safe, the exclusive save (never over a file, never through a link at the name) and the prune
// of the default downloads folder.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { attachmentsOf, findRef, attachmentLine, safeFileName, saveFile, pruneOld, sizeText, REF_RE } = require('../dist/lib/files')
const { sha } = require('../dist/lib/util')
const { tmpDir, ago, S } = require('./fakes')

const SP = S.dm
const up = (id, name, type = 'application/pdf') => ({ name: `${SP}/messages/M/attachments/${id}`, contentName: name, contentType: type, source: 'UPLOADED_CONTENT', attachmentDataRef: { resourceName: `RES-${id}` } })

test('attachmentsOf: oldest message first, a ref per file, uploaded, Drive and other kinds', () => {
  const msgs = [
    { name: `${SP}/messages/M2`, createTime: ago(5), attachment: [up('B', 'plan.pdf'), { name: `${SP}/messages/M2/attachments/C`, contentName: 'spec', source: 'DRIVE_FILE', driveDataRef: { driveFileId: 'abcdefghij0123' } }] },
    { name: `${SP}/messages/M1`, createTime: ago(10), attachment: [up('A', 'a\nb.png', 'image/png')] },
    { name: `${SP}/messages/M3`, createTime: ago(1), attachment: [{ contentName: 'odd', source: 'DRIVE_FILE', driveDataRef: { driveFileId: 'x/../y' } }, null] },
    { name: `${SP}/messages/M4`, createTime: ago(1) },
  ]
  const list = attachmentsOf(msgs)
  assert.deepEqual(list.map((a) => [a.name, a.kind]), [['a b.png', 'uploaded'], ['plan.pdf', 'uploaded'], ['spec', 'drive'], ['odd', 'other']])
  assert.equal(list[0].ref, sha(`${SP}/messages/M/attachments/A`, 12))
  assert.ok(list.every((a) => REF_RE.test(a.ref)))
  assert.equal(list[3].ref, sha(`${SP}/messages/M3#0`, 12), 'a nameless one is keyed by its message and place')
  assert.equal(list[1].resourceName, 'RES-B')
  assert.equal(list[2].driveUrl, 'https://drive.google.com/open?id=abcdefghij0123')
  assert.equal(list[3].driveId, undefined, 'a Drive id that is not one is never linked')
  assert.equal(attachmentLine(list[1]), `plan.pdf (application/pdf) · ref ${list[1].ref}`)
  assert.match(attachmentLine(list[2]), /^spec · Google Drive file abcdefghij0123 \(https:\/\/drive\.google\.com\/open\?id=abcdefghij0123\) · ref [0-9a-f]{12}$/)
  assert.match(attachmentLine(list[3]), /no file to download/)
})

test('findRef: one hit, none, and a ref two attachments share refused', () => {
  const list = [{ ref: 'aaaaaaaa', name: 'x' }, { ref: 'bbbbbbbb', name: 'y' }, { ref: 'bbbbbbbb', name: 'z' }]
  assert.equal(findRef(list, 'aaaaaaaa').item.name, 'x')
  assert.deepEqual(findRef(list, 'cccccccc'), { error: null })
  assert.match(findRef(list, 'bbbbbbbb').error, /names 2 attachments/)
})

test('safeFileName: one plain base name, never empty or hidden', () => {
  assert.equal(safeFileName('plan.pdf'), 'plan.pdf')
  assert.equal(safeFileName('../../etc/passwd'), '_.._etc_passwd')
  assert.equal(safeFileName('C:\\x\\y.txt'), 'C__x_y.txt')
  assert.equal(safeFileName('.bashrc'), 'bashrc')
  assert.equal(safeFileName('invoice\u202Efdp.exe'), 'invoicefdp.exe', 'a bidi override is dropped')
  assert.equal(safeFileName('a\u0000b\u200Bc\n.txt'), 'abc.txt')
  for (const empty of ['', '   ', '...', null, '\u202E']) assert.equal(safeFileName(empty), 'attachment')
  const long = safeFileName(`${'x'.repeat(300)}.pdf`)
  assert.equal(Buffer.byteLength(long), 200)
  assert.ok(long.endsWith('.pdf'))
  const wide = safeFileName(`${'Ж'.repeat(83)}€€€.pdf`) // 2- and 3-byte characters: the cap is in bytes
  assert.ok(Buffer.byteLength(wide) <= 200 && Buffer.byteLength(`${wide.slice(0, -4)} (100).pdf`) <= 255)
  assert.ok(wide.endsWith('.pdf'))
  assert.equal(safeFileName(`${'😀'.repeat(60)}.txt`).replace('.txt', '').length % 2, 0, 'never half a surrogate pair')
  for (const agent of ['CLAUDE.md', 'claude.md', 'CLAUDE.local.md', 'AGENTS.md', 'GEMINI.md']) assert.equal(safeFileName(agent), `chat-${agent}`)
  assert.equal(safeFileName('CLAUDE.md.pdf'), 'CLAUDE.md.pdf')
})

test('saveFile: exclusive, numbered when taken, never through a link at the name', async () => {
  const dir = tmpDir()
  const outside = path.join(tmpDir(), 'target')
  fs.writeFileSync(outside, 'keep')
  const a = await saveFile(dir, 'plan.pdf', Buffer.from('one'))
  const b = await saveFile(dir, 'plan.pdf', Buffer.from('two'))
  assert.equal(a, path.join(dir, 'plan.pdf'))
  assert.equal(b, path.join(dir, 'plan (2).pdf'))
  fs.symlinkSync(outside, path.join(dir, 'link.txt'))
  const c = await saveFile(dir, 'link.txt', Buffer.from('three'))
  assert.equal(c, path.join(dir, 'link (2).txt'))
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep')
  assert.equal(fs.readFileSync(a, 'utf8'), 'one')
  assert.equal(fs.statSync(a).mode & 0o777, 0o600, 'someone\'s private file: the owner only')
  assert.equal(await saveFile(dir, 'README', Buffer.from('r')), path.join(dir, 'README'))
  assert.equal(await saveFile(dir, 'README', Buffer.from('r')), path.join(dir, 'README (2)'))
  await assert.rejects(saveFile(path.join(dir, 'nope'), 'x', Buffer.from('')), /ENOENT/)
})

test('pruneOld: plain files past the week go; new ones, links and folders stay', async () => {
  const dir = tmpDir()
  const now = Date.now()
  const old = path.join(dir, 'old.pdf')
  const fresh = path.join(dir, 'new.pdf')
  fs.writeFileSync(old, 'o')
  fs.writeFileSync(fresh, 'n')
  const week = 7 * 24 * 3600 * 1000
  fs.utimesSync(old, new Date(now - week - 60000), new Date(now - week - 60000))
  fs.mkdirSync(path.join(dir, 'sub'))
  fs.symlinkSync(old, path.join(dir, 'link'))
  await pruneOld(dir, now)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['link', 'new.pdf', 'sub'])
  await pruneOld(path.join(dir, 'missing'), now)
  const archive = tmpDir()
  const kept = path.join(archive, 'old.txt')
  fs.writeFileSync(kept, 'k')
  fs.utimesSync(kept, new Date(now - week - 60000), new Date(now - week - 60000))
  const linked = path.join(tmpDir(), 'downloads')
  fs.symlinkSync(archive, linked)
  await pruneOld(linked, now)
  assert.ok(fs.existsSync(kept), 'a downloads folder that is a link is never pruned')
})

test('discussPrompt keeps the files hint when it cuts a long conversation', () => {
  const { readableText, discussPrompt } = require('../dist/lib/readable')
  const msgs = [{ name: `${SP}/messages/M`, createTime: ago(1), text: 'x'.repeat(17000), attachment: [up('A', 'plan.pdf')] }]
  const text = readableText({ id: SP, title: 'T', where: 'W', messages: msgs, senderOf: () => 'Sam', isUnread: () => false })
  const p = discussPrompt('T', 'W', text, 4000)
  assert.ok(p.length <= 4000)
  assert.match(p, new RegExp(`Files: ccc chat download ${SP} <ref> \\[folder\\]`))
  assert.match(p, /^About the Google Chat conversation "T" in W/)
  assert.match(p, /…/)
  const plain = readableText({ id: SP, title: 'T', where: 'W', messages: [{ ...msgs[0], attachment: [] }], senderOf: () => 'Sam', isUnread: () => false })
  assert.doesNotMatch(plain, /Files:/)
  // A sender's message that ends with the same words is not lifted: the cap holds.
  const fake = readableText({ id: SP, title: 'T', where: 'W', messages: [{ ...msgs[0], attachment: [], text: `${'-'.repeat(60)}\nFiles: ccc chat download ${'y'.repeat(19000)}` }], senderOf: () => 'Sam', isUnread: () => false })
  assert.ok(discussPrompt('T', 'W', fake, 4000).length <= 4000)
  assert.ok(discussPrompt('T', 'W', `a\n\n${'-'.repeat(60)}\nFiles: ccc chat download ${'z'.repeat(5000)}`, 4000).length <= 4000)
})

test('sizeText', () => {
  assert.equal(sizeText(12), '12 bytes')
  assert.equal(sizeText(2048), '2 KB')
  assert.equal(sizeText(25 * 1024 * 1024), '25.0 MB')
})
