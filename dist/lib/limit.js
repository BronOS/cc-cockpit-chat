'use strict'
// A small call limiter (bronos.jira's lib/service.js createLimiter, copied: each bronos plugin ships its
// own files, no shared package). Used by the inbox feed's `content(id)`, which reads Google Chat for
// another plugin and so counts and caps its own callers (`ccc guide api`, services: "a provider that
// must protect itself counts and caps its own callers").
//
// At most `concurrency` running and `perMinute` started in any 60 s; up to `queue` calls wait for a
// free slot, more are refused at once. `run(fn)` resolves or rejects with fn's outcome; a refusal is
// an Error `<prefix>: busy ...` or `<prefix>: too many ...`.

function createLimiter(o) {
  const now = o.now || Date.now
  const prefix = o.prefix || 'chat'
  const starts = []
  const waiting = []
  let running = 0
  function refuse(text) {
    return Promise.reject(new Error(`${prefix}: ${text}`))
  }
  function next() {
    while (running < o.concurrency && waiting.length) {
      const w = waiting.shift()
      start(w.fn).then(w.resolve, w.reject)
    }
  }
  function start(fn) {
    running++
    starts.push(now())
    return Promise.resolve()
      .then(fn)
      .finally(() => {
        running--
        next()
      })
  }
  return {
    run(fn) {
      const t = now()
      while (starts.length && t - starts[0] >= 60000) starts.shift()
      if (starts.length + waiting.length >= o.perMinute) return refuse(`too many ${o.what} (at most ${o.perMinute} a minute); try again in a minute`)
      if (running < o.concurrency) return start(fn)
      if (waiting.length >= o.queue) return refuse(`busy (${o.what}: ${o.concurrency} at a time, ${o.queue} waiting); try again shortly`)
      return new Promise((resolve, reject) => waiting.push({ fn, resolve, reject }))
    },
    get running() {
      return running
    },
  }
}

// The inbox feed's content(id) (spec review A2, A43): one at a time, 30 a minute, nothing waits.
const CONTENT_LIMIT = Object.freeze({ concurrency: 1, perMinute: 30, queue: 0, what: 'full items', prefix: 'chat' })

module.exports = { createLimiter, CONTENT_LIMIT }
