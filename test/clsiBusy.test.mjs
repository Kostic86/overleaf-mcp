// Compiles of one project wait for each other; a busy CLSI is asked again.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { Overleaf, OverleafError } from '../src/overleaf.js'

function view(retry = [1, 1]) {
  return new Overleaf({ mongoUrl: 'mongodb://127.0.0.1:1/x', clsiUrl: 'http://clsi', clsiBusyRetryMs: retry }).forUser(new ObjectId())
}

async function withFetch(fake, fn) {
  const real = globalThis.fetch
  globalThis.fetch = fake
  try {
    return await fn()
  } finally {
    globalThis.fetch = real
  }
}

test('requests for the same project run one after another, others alongside', async () => {
  const v = view()
  let running = 0
  let most = 0
  const order = []
  const fake = async url => {
    running++
    most = Math.max(most, running)
    order.push(`start ${url}`)
    await new Promise(resolve => setTimeout(resolve, 10))
    order.push(`end ${url}`)
    running--
    return new Response('{}', { status: 200 })
  }
  await withFetch(fake, () =>
    Promise.all([
      v._clsiPost('a', '/a/1', {}, { what: 'x', timeoutMs: 1000 }),
      v._clsiPost('a', '/a/2', {}, { what: 'x', timeoutMs: 1000 }),
    ])
  )
  assert.deepEqual(order, ['start http://clsi/a/1', 'end http://clsi/a/1', 'start http://clsi/a/2', 'end http://clsi/a/2'])
  assert.equal(most, 1)

  running = most = 0
  await withFetch(fake, () =>
    Promise.all([
      v._clsiPost('a', '/a/1', {}, { what: 'x', timeoutMs: 1000 }),
      v._clsiPost('b', '/b/1', {}, { what: 'x', timeoutMs: 1000 }),
    ])
  )
  assert.equal(most, 2)
  assert.equal(v.shared.clsiQueues.size, 0, 'queues are cleaned up')
})

test('a failed request does not stop the next one for the project', async () => {
  const v = view()
  let calls = 0
  const fake = async () => (++calls === 1 ? new Response('boom', { status: 500 }) : new Response('{}', { status: 200 }))
  await withFetch(fake, async () => {
    const [first, second] = await Promise.allSettled([
      v._clsiPost('a', '/a', {}, { what: 'Compiling', timeoutMs: 1000 }),
      v._clsiPost('a', '/a', {}, { what: 'Compiling', timeoutMs: 1000 }),
    ])
    assert.match(first.reason.message, /Compiling failed: HTTP 500/)
    assert.equal(second.status, 'fulfilled')
  })
})

test('423 and 503 are tried again, then reported in plain words', async () => {
  const v = view([1, 1])
  const answers = [423, 503, 200]
  const res = await withFetch(async () => new Response('{}', { status: answers.shift() }), () =>
    v._clsiPost('a', '/a', {}, { what: 'Compiling', timeoutMs: 1000 })
  )
  assert.equal(res.status, 200)

  let calls = 0
  await withFetch(
    async () => {
      calls++
      return new Response('{}', { status: 423 })
    },
    () =>
      assert.rejects(
        v._clsiPost('a', '/a', {}, { what: 'Compiling', timeoutMs: 1000 }),
        err => err instanceof OverleafError && /another compile of this project is still running/.test(err.message)
      )
  )
  assert.equal(calls, 3)
})
