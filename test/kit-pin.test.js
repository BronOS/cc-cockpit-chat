'use strict'
// The vendored overlay kit (vendor/cc-kit, from cc-cockpit's kit/) is pinned: every file its SHA256SUMS
// lists hashes as listed, so a hand edit or a partial update fails here. Update the kit by copying a whole
// release (dist/, host/, VERSION, SHA256SUMS) over it.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const KIT = path.join(__dirname, '..', 'vendor', 'cc-kit')

test('the vendored kit matches its SHA256SUMS', () => {
  const lines = fs.readFileSync(path.join(KIT, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean)
  const listed = lines.map((l) => {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(l)
    assert.ok(m, `a sha256sum line: ${l}`)
    return { sum: m[1], file: m[2] }
  })
  assert.deepEqual(listed.map((x) => x.file).sort(), ['VERSION', 'dist/cc-kit.css', 'dist/cc-kit.js', 'host/shared-page.js'])
  for (const { sum, file } of listed) {
    const got = crypto.createHash('sha256').update(fs.readFileSync(path.join(KIT, file))).digest('hex')
    assert.equal(got, sum, file)
  }
  assert.equal(fs.readFileSync(path.join(KIT, 'VERSION'), 'utf8').trim(), '0.1.5')
})
