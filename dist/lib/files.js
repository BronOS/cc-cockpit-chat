'use strict'
// Attachments for Claude (0.6.0): `ccc chat attachments <id>` lists a conversation's files with a
// short ref each, `ccc chat download <id> <ref> [folder]` saves an uploaded one to disk so Claude
// can read it. Before this, `show` printed the names only and Claude had no way to the bytes: the
// sign-in's tokens never leave the host, so the host has to do the download.
//
// - Uploaded files (`source UPLOADED_CONTENT`, an `attachmentDataRef.resourceName`) come through
//   `media.download`, the call the conversation window's pictures already make with the
//   `chat.messages.readonly` scope the sign-in has: no new scope.
// - A Drive file (`DRIVE_FILE`, a `driveDataRef.driveFileId`) is not stored in Chat. Reading it would
//   need a Drive scope (the whole Drive, a restricted scope), so the plugin prints its id and link
//   and leaves it to a Google Drive tool; it never downloads one.
// - The ref is the first 12 hex digits of sha256 of the attachment's resource name (Chat names every
//   attachment `spaces/S/messages/M/attachments/A`): stable across reads and it holds nothing of the
//   name. 48 bits, so a listed ref that aged out of the newest page does not name another file read
//   later (review: 8 digits left that to chance). A ref two attachments of one conversation share is
//   refused as ambiguous rather than guessed.
// - The file name is the sender's (`contentName`): untrusted. It is cut to a plain base name (no
//   separators, control, bidi or invisible characters, no leading dot, at most 200 UTF-8 bytes so
//   ` (100)` still fits a 255-byte name), a name an agent loads as instructions (`CLAUDE.md`,
//   `AGENTS.md` ...) gets a `chat-` prefix (saved into a project folder it would be read by every
//   later session there), and the file is created exclusively (`wx`: never over an existing file,
//   never through a link left at the name), mode 0600 (someone's private file, maybe in a shared
//   folder), with ` (2)`, ` (3)` ... when the name is taken.
// - The default folder is the plugin's own `<dataDir>/downloads`, pruned of files older than a week
//   at each download, and only when it is a real folder (a link there could point at an archive); a
//   folder the caller names is used as it is (it must exist) and never pruned.

const fs = require('node:fs')
const path = require('node:path')
const { cut, oneLine, sha } = require('./util')
const T = require('./time')

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024 // read whole into memory; `ccc` gives a handler 30 s
const KEEP_MS = 7 * 24 * 3600 * 1000 // the default folder's files older than this go at the next download
const REF_LEN = 12
const REF_RE = /^[0-9a-f]{12}$/
const NAME_MAX_BYTES = 200
// Files Claude Code and other agents read as instructions when they sit in a project folder.
const AGENT_FILES = new Set(['claude.md', 'claude.local.md', 'agents.md', 'gemini.md'])
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/
// Control characters, the bidi controls and the zero-width ones: a name with them can read as
// another name in a terminal or a file list.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g

/**
 * The attachments of `messages` (raw Chat messages, any order), oldest message first:
 * `[{ ref, name, type, kind: 'uploaded'|'drive'|'other', resourceName?, driveId?, driveUrl?, message, at }]`.
 */
function attachmentsOf(messages) {
  const out = []
  const sorted = [...messages].sort((a, b) => T.compare(a.createTime, b.createTime))
  for (const raw of sorted) {
    const list = Array.isArray(raw.attachment) ? raw.attachment : []
    list.forEach((a, i) => {
      if (!a || typeof a !== 'object') return
      const key = typeof a.name === 'string' && a.name ? a.name : `${raw.name}#${i}`
      const item = {
        ref: sha(key, REF_LEN),
        name: cut(oneLine(a.contentName) || 'attachment', 200),
        type: typeof a.contentType === 'string' ? cut(oneLine(a.contentType), 80) : '',
        kind: 'other',
        message: raw,
        at: T.ms(raw.createTime),
      }
      const res = a.attachmentDataRef && a.attachmentDataRef.resourceName
      const drive = a.driveDataRef && a.driveDataRef.driveFileId
      if (typeof res === 'string' && res) {
        item.kind = 'uploaded'
        item.resourceName = res
      } else if (typeof drive === 'string' && DRIVE_ID_RE.test(drive)) {
        item.kind = 'drive'
        item.driveId = drive
        item.driveUrl = `https://drive.google.com/open?id=${drive}`
      }
      out.push(item)
    })
  }
  return out
}

/** The attachment `ref` names in `list`: `{ item }`, or `{ error }` (none, or two share it). */
function findRef(list, ref) {
  const hits = list.filter((a) => a.ref === ref)
  if (hits.length === 1) return { item: hits[0] }
  if (hits.length > 1) return { error: `ref ${ref} names ${hits.length} attachments of this conversation: download it in Google Chat` }
  return { error: null }
}

/** One attachment as one line of text (the readable text and `ccc chat attachments`). */
function attachmentLine(a) {
  if (a.kind === 'drive') return `${a.name} · Google Drive file ${a.driveId} (${a.driveUrl}) · ref ${a.ref}`
  return `${a.name}${a.type ? ` (${a.type})` : ''} · ${a.kind === 'uploaded' ? `ref ${a.ref}` : 'no file to download'}`
}

/** A file name from a sender's `contentName`: one plain base name, never empty, never hidden. */
function safeFileName(name) {
  let s = String(name == null ? '' : name).normalize('NFC').replace(HIDDEN, '').replace(/[/\\:]/g, '_')
  s = s.replace(/\s+/g, ' ').trim().replace(/^[.\s]+/, '').replace(/[.\s]+$/, '')
  if (!s) return 'attachment'
  if (AGENT_FILES.has(s.toLowerCase())) s = `chat-${s}`
  if (Buffer.byteLength(s) > NAME_MAX_BYTES) {
    const ext = path.extname(s)
    const keep = ext.length > 0 && Buffer.byteLength(ext) <= 16 ? ext : ''
    const chars = Array.from(keep ? s.slice(0, -keep.length) : s) // code points: never half a pair
    while (chars.length && Buffer.byteLength(chars.join('') + keep) > NAME_MAX_BYTES) chars.pop()
    s = chars.join('').trimEnd() + keep
  }
  return s
}

/**
 * Write `buf` as `name` in `dir`, never over anything there: `name`, then `name (2)` ... `(100)`.
 * Resolves to the path written. A failed write removes the file it created (exclusive: its own).
 */
async function saveFile(dir, name, buf) {
  const ext = path.extname(name)
  const base = ext && ext !== name ? name.slice(0, -ext.length) : name
  for (let i = 1; i <= 100; i++) {
    const file = path.join(dir, i === 1 ? name : `${base} (${i})${ext}`)
    let fh
    try {
      fh = await fs.promises.open(file, 'wx', 0o600)
    } catch (e) {
      if (e && e.code === 'EEXIST') continue
      throw e
    }
    try {
      await fh.writeFile(buf)
      await fh.close()
      return file
    } catch (e) {
      await fh.close().catch(() => {})
      await fs.promises.unlink(file).catch(() => {})
      throw e
    }
  }
  throw new Error(`${name} and 99 numbered names are taken in ${dir}`)
}

/** Remove the plain files of `dir` (not below it, not links) last changed before `now - keepMs`. */
async function pruneOld(dir, now, keepMs = KEEP_MS) {
  let entries
  try {
    if (!(await fs.promises.lstat(dir)).isDirectory()) return
    entries = await fs.promises.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isFile()) continue
    const file = path.join(dir, e.name)
    try {
      const st = await fs.promises.lstat(file)
      if (st.isFile() && st.mtimeMs < now - keepMs) await fs.promises.unlink(file)
    } catch {}
  }
}

/** `1.2 MB`, `830 KB`, `12 bytes`. */
function sizeText(n) {
  if (n < 1024) return `${n} bytes`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

module.exports = { attachmentsOf, findRef, attachmentLine, safeFileName, saveFile, pruneOld, sizeText, MAX_DOWNLOAD_BYTES, KEEP_MS, REF_RE }
