'use strict'
// What the conversation window shows each copy (panels/threadlogic.js, free of the DOM), by the access main
// gave the copy and the app's features.
const test = require('node:test')
const assert = require('node:assert/strict')
const { partsFor, firstTab } = require('../panels/threadlogic')

const ALL = { notes: true, ask: true, discuss: true }

test('a read guest gets no write controls', () => {
  const p = partsFor({ access: 'read', tab: 'ask', features: { notes: true, ask: false, discuss: false } })
  assert.equal(p.canWrite, false)
  assert.equal(p.notes, true, 'it reads the notes')
  assert.equal(p.ask, false)
  assert.equal(p.askContinue, false)
  assert.deepEqual(p.actions, [], 'no Note, no Ask about this')
  assert.deepEqual(p.tabs, ['details'])
  assert.equal(firstTab(p, 'ask'), 'details')
  // Even when an app offered Ask to a read copy, the page does not show it.
  const q = partsFor({ access: 'read', features: ALL })
  assert.equal(q.ask, false)
  assert.deepEqual(q.actions, [])
})

test('the owner: notes, the note for Claude, Ask with Continue in a tab, both selection actions', () => {
  const p = partsFor({ access: 'owner', tab: 'ask', features: ALL })
  assert.deepEqual(p, { access: 'owner', notes: true, canWrite: true, globalNote: true, ask: true, askContinue: true, actions: ['note', 'ask'], tabs: ['details', 'ask'] })
  assert.equal(firstTab(p, 'ask'), 'ask')
  assert.equal(firstTab(p, 'reply'), 'details', 'a tab this window has not: the first')
})

test('a write guest: notes and Ask, no Continue in a tab', () => {
  const p = partsFor({ access: 'write', features: ALL })
  assert.equal(p.canWrite, true)
  assert.equal(p.ask, true)
  assert.equal(p.askContinue, false)
  assert.deepEqual(p.actions, ['note', 'ask'])
})

test('an older app (no notes, no Ask): the conversation and Details only', () => {
  const p = partsFor({ access: 'owner', features: { notes: false, ask: false, discuss: false } })
  assert.equal(p.notes, false)
  assert.equal(p.globalNote, false)
  assert.equal(p.ask, false)
  assert.deepEqual(p.actions, [])
  assert.deepEqual(p.tabs, ['details'])
})

test('fail closed: a missing or unknown access is read', () => {
  for (const init of [undefined, null, {}, { access: 'admin', features: ALL }, { access: 'Owner', features: ALL }]) {
    const p = partsFor(init)
    assert.equal(p.access, 'read')
    assert.equal(p.canWrite, false)
    assert.equal(p.ask, false)
  }
})
