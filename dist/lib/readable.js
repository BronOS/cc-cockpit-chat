'use strict'
// A conversation as readable plain text: what `ccc chat show` prints, what the reviewer shows in its
// text mode, and what Discuss / New session hand to Claude (design: `About the Google Chat
// conversation "<title>" in <space>` + the readable text). No link to Chat (answer 2).

const { cut, oneLine, stamp } = require('./util')
const { cardsText } = require('./model')
const { mentionText } = require('./names')
const T = require('./time')
const { attachmentsOf, attachmentLine } = require('./files')

const MESSAGE_TEXT_MAX = 20000
const PROMPT_MAX = 16000
const FILES_RULE = '-'.repeat(60)
const FILES_HINT = 'Files: ccc chat download '
const FILES_TAIL_MAX = 600 // the hint is about 300 characters with a thread id

/** One message's text: its plain text (mentions as `@Name`), else its cards' text. */
function messageText(raw, nameOf, me) {
  if (raw.deleteTime || raw.deletionMetadata) return '(deleted)'
  const text = typeof raw.text === 'string' && raw.text.trim() ? mentionText(raw.text, nameOf, me) : cardsText(raw)
  return cut(String(text || '').replace(/\r\n?/g, '\n').trim(), MESSAGE_TEXT_MAX)
}

/**
 * The conversation as text, oldest message first: the title, where it is, then per message who,
 * when, its text, its files (each with its download ref). Unread messages are marked `[unread]`.
 *
 * @param {{ id?: string, title: string, where: string, messages: object[], note?: string, senderOf: Function, isUnread: Function, nameOf?: Function, me?: string }} c
 */
function readableText(c) {
  const msgs = [...c.messages].sort((a, b) => T.compare(a.createTime, b.createTime))
  const lines = [oneLine(c.title) || '(no text)']
  if (c.where) lines.push(c.where)
  if (c.note) lines.push(`(${c.note})`)
  lines.push(`${msgs.length} message${msgs.length === 1 ? '' : 's'}, oldest first.`)
  for (const raw of msgs) {
    lines.push('', '-'.repeat(60), `${c.isUnread(raw) ? '[unread] ' : ''}${c.senderOf(raw)} · ${stamp(T.ms(raw.createTime)) || '-'}`)
    const q = raw.quotedMessageMetadata && raw.quotedMessageMetadata.quotedMessageSnapshot
    if (q && typeof q.text === 'string' && q.text.trim()) lines.push(`> ${cut(oneLine(q.text), 500)}`)
    lines.push('', messageText(raw, c.nameOf, c.me) || '(no text)')
    const files = attachmentsOf([raw])
    if (files.length) lines.push('', 'Attachments:', ...files.map((a) => `  ${attachmentLine(a)}`))
  }
  // How Claude gets a file (0.6.0): the conversation's id is in no other line of the text, and
  // Discuss keeps the end of it, so the hint goes last.
  const all = attachmentsOf(msgs)
  if (c.id && all.some((a) => a.kind !== 'other')) {
    lines.push('', FILES_RULE, `${FILES_HINT}${c.id} <ref> [folder] saves an uploaded one and prints its path; a Google Drive file is not in Chat (fetch it by its Drive id with a Google Drive tool).`)
  }
  return lines.join('\n')
}

/**
 * What Discuss and New session hand to Claude: it starts `About the Google Chat conversation
 * "<title>" in <space>` (never `/`, `!`, `#` or `&`, which the app refuses), then the readable text,
 * capped.
 */
function discussPrompt(title, where, text, max = PROMPT_MAX) {
  const head = `About the Google Chat conversation "${cut(oneLine(title) || '(no text)', 200)}" in ${cut(oneLine(where) || 'Google Chat', 120)}`
  // The files hint is the text's last block and the cut keeps the start: lift it out and put it back.
  // Only a short tail is ours: a message body can hold the same words, and lifting 20 000 of them
  // would break the cap.
  const found = text.lastIndexOf(`\n\n${FILES_RULE}\n${FILES_HINT}`)
  const at = found >= 0 && text.length - found <= FILES_TAIL_MAX ? found : -1
  const tail = at >= 0 ? text.slice(at) : ''
  const body = `${head}\n\nThe conversation as it is now (the plugin changes nothing in Google Chat but the read state):\n\n${at >= 0 ? text.slice(0, at) : text}`
  return cut(body, Math.max(0, max - tail.length)) + tail
}

module.exports = { readableText, messageText, discussPrompt, PROMPT_MAX }
