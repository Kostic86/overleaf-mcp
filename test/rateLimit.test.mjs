import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { RateLimiter, limitMessage } from '../src/rateLimit.js'
import { instrumentServer } from '../src/usage.js'

test('RateLimiter: sliding minute per key, compiles counted separately', () => {
  let now = 1_000_000
  const limiter = new RateLimiter({ callsPerMinute: 3, compilesPerMinute: 1, now: () => now })
  assert.equal(limiter.take('a', 'read_file'), null)
  now += 10_000
  assert.equal(limiter.take('a', 'compile'), null)
  const compile = limiter.take('a', 'compile')
  assert.deepEqual(compile, { limit: 1, what: 'compiles', retryAfterSeconds: 60, first: true })
  assert.equal(limiter.take('a', 'read_file'), null)
  const calls = limiter.take('a', 'read_file')
  assert.equal(calls.what, 'calls')
  assert.equal(calls.retryAfterSeconds, 50)
  assert.equal(calls.first, true)
  assert.equal(limiter.take('a', 'read_file').first, false)
  // Other keys are not affected
  assert.equal(limiter.take('b', 'read_file'), null)
  // The oldest call leaves the window; refused calls did not count
  now += 50_000
  assert.equal(limiter.take('a', 'read_file'), null)
  assert.equal(limiter.take('a', 'read_file').what, 'calls')
  assert.match(limitMessage(calls), /3 calls per minute.*50 seconds/)
})

test('RateLimiter: 0 means no limit', () => {
  const limiter = new RateLimiter({ callsPerMinute: 0, compilesPerMinute: 0 })
  for (let i = 0; i < 500; i++) assert.equal(limiter.take('a', 'compile'), null)
})

test('instrumentServer refuses calls over the limit and logs only the first refusal', async () => {
  const tools = new Map()
  const server = { registerTool: (name, def, handler) => tools.set(name, handler) }
  const records = []
  let ran = 0
  instrumentServer(server, {
    access: { user: { _id: new ObjectId() }, key: { keyId: new ObjectId(), name: 'k' } },
    usageLog: { enabled: true, record: async e => records.push(e) },
    limiter: new RateLimiter({ callsPerMinute: 2 }),
  })
  server.registerTool('read_file', {}, async () => (ran++, { content: [] }))
  const results = []
  for (let i = 0; i < 6; i++) results.push(await tools.get('read_file')({}))
  await new Promise(r => setTimeout(r, 10))
  assert.equal(ran, 2)
  assert.deepEqual(results.map(r => Boolean(r.isError)), [false, false, true, true, true, true])
  assert.equal(records.length, 3)
  assert.match(records[2].error, /Too many requests/)
})
