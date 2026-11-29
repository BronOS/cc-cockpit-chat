'use strict'
// The inbox feed's `content(id)` (docs/design.md, "Full conversations for other plugins"): a conversation as the
// plain parts another plugin reads to summarise it. The pure parts; the host (dist/host.js) reads the
// messages, the names and the pictures, and keeps the limits.
//
// - Which messages: the newest 20 of the thread (or of the DM, group chat or flat space; a longer
//   thread's opening message is read too, so the first part is what was asked), cut at
//   the item's rev, the conversation's latest message from someone else as the feed told it. That
//   message must be among those read (else null: the next poll's item brings the new rev). Messages
//   from others after it are left out: they are a newer rev the next poll tells, or replies the feed
//   does not count as new (a plain reply in a thread the person does not follow), whose thread keeps its
//   root as the rev for good, so answering null there would never give a line. The person's own later
//   replies stay: they say what is already answered.
// - Parts, oldest first, one per message: its text as the reader shows it (mentions named, a bot's
//   cards as text), then `Attachments: <names>` when it has files; deleted messages and the snapshot of
//   a quoted message are left out (the quote is someone's older words, as Gmail cuts quoted history).
//   `from` is the sender as the panel names them, `self` marks the person's own.
// - Caps: a message 2,500 characters, cut at its end; then the oldest after the first go whole
//   until the total is at most 50,000 (20 x 2,500 = 50,000, so that is only the safety net).
// - No words at all: no parts (the host answers `{ rev, parts: [] }`, "nothing to read").

const { messageText } = require('./readable')
const { cut, oneLine } = require('./util')
const T = require('./time')

const CAPS = { message: 2500, total: 50000, from: 120, messages: 20 }

/**
 * The messages the item's rev covers, oldest first: up to the rev's message, then only the person's
 * own; null when the rev's message is not among them.
 * @param {object[]} raws Chat messages as read (any order)
 * @param {string} latestId the resource name of the rev's message
 * @param {(raw: object) => boolean} mine the person's own message
 */
function revWindow(raws, latestId, mine) {
  const sorted = [...raws].sort((a, b) => T.compare(a.createTime, b.createTime))
  const at = sorted.findIndex((m) => m && m.name === latestId)
  if (at < 0) return null
  return [...sorted.slice(0, at + 1), ...sorted.slice(at + 1).filter((m) => mine(m))]
}

/**
 * One part per message with words, capped and fitted.
 * @param {object[]} msgs raw messages, oldest first (revWindow)
 * @param {{ senderOf: (raw: object) => string, nameOf: (userId: string) => string, me: string, mine: (raw: object) => boolean }} o
 */
function conversationParts(msgs, o) {
  const parts = []
  for (const raw of msgs) {
    if (!raw || raw.deleteTime || raw.deletionMetadata) continue
    const files = (Array.isArray(raw.attachment) ? raw.attachment : []).map((a) => a && oneLine(a.contentName || 'attachment')).filter(Boolean)
    const body = messageText(raw, o.nameOf, o.me)
    const text = cut([body, files.length ? `Attachments: ${files.join(', ')}` : ''].filter(Boolean).join('\n'), CAPS.message)
    if (!text.trim()) continue
    const p = {}
    const from = cut(oneLine(o.senderOf(raw) || ''), CAPS.from)
    if (from) p.from = from
    const time = T.parse(raw.createTime) !== null ? T.ms(raw.createTime) : 0
    if (time > 0) p.time = time
    p.text = text
    if (o.mine(raw)) p.self = true
    parts.push(p)
  }
  return fitParts(parts, CAPS.total)
}

/**
 * At most `total` characters of text: the oldest parts after the first go whole until it fits; when
 * the first and the newest alone are over, the newest is cut at its end. (As bronos.jira's.)
 */
function fitParts(parts, total) {
  const size = (list) => list.reduce((n, p) => n + p.text.length, 0)
  if (size(parts) <= total) return parts
  const [first, ...rest] = parts
  while (rest.length > 1 && first.text.length + size(rest) > total) rest.shift()
  const out = [first, ...rest]
  let over = size(out) - total
  for (let i = out.length - 1; i >= 0 && over > 0; i--) {
    const keep = Math.max(0, out[i].text.length - over)
    over -= out[i].text.length - keep
    out[i] = { ...out[i], text: out[i].text.slice(0, keep) }
  }
  return out.filter((p) => p.text)
}

module.exports = { revWindow, conversationParts, fitParts, CAPS }
