// edit_file's path into Overleaf: an operation on the version that was read,
// queued for document-updater over Redis the way real-time does it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { Overleaf, OverleafError } from '../src/overleaf.js'
import { applyTextOp } from '../src/textops.js'

const projectId = new ObjectId().toString()
const docId = new ObjectId().toString()

/**
 * Redis plus a document-updater that reads the queue like Overleaf 6.3:
 * updates on PendingProjectUpdates:{project}, project ids on
 * pending-updates-list, results published on editor-events.
 */
function fakeOverleaf({ text, version = 10, docUpdater = 'current', reject = null, rejectWhenStoring = null, type } = {}) {
  const lists = new Map()
  const subscribers = new Set()
  const doc = { text, version, ops: [] }
  const publish = (channel, message) => {
    for (const s of subscribers) if (s.channels.includes(channel)) s.listener(JSON.stringify(message), channel)
  }

  /** Someone types in the editor: an op that becomes the next version. */
  doc.type = (p, insert) => {
    doc.text = doc.text.slice(0, p) + insert + doc.text.slice(p)
    doc.ops.push({ v: doc.version, op: [{ p, i: insert }], meta: { source: 'editor-client' } })
    doc.version++
  }

  // Transform an incoming component past ops it has not seen (inserts only,
  // which is all these tests need)
  const transform = (op, sinceVersion) => {
    for (const seen of doc.ops.filter(o => o.v >= sinceVersion)) {
      for (const s of seen.op) {
        op = op.map(c => (c.p >= s.p ? { ...c, p: c.p + s.i.length } : c))
      }
    }
    return op
  }

  const processQueue = id => {
    const key = `PendingProjectUpdates:{${id}}`
    const updates = (lists.get(key) || []).splice(0)
    for (const raw of updates) {
      const update = JSON.parse(raw)
      if (reject) {
        publish('editor-events', { project_id: id, doc_id: update.doc, error: reject, message: 'otUpdateError' })
        continue
      }
      const op = transform(update.op, update.v)
      if (rejectWhenStoring) {
        // Like document-updater: the op is announced, then storing it fails
        publish('editor-events', { project_id: id, doc_id: update.doc, op: { ...update, op }, message: 'otUpdateApplied' })
        setTimeout(() => publish('editor-events', { project_id: id, doc_id: update.doc, error: rejectWhenStoring }), 20)
        continue
      }
      doc.text = applyTextOp(doc.text, op)
      const applied = { ...update, op, v: doc.version }
      doc.ops.push(applied)
      doc.version++
      publish('editor-events', { project_id: id, doc_id: update.doc, op: applied, message: 'otUpdateApplied' })
    }
  }

  const redis = {
    isReady: true,
    pushed: [],
    async rPush(key, value) {
      this.pushed.push([key, value])
      if (!lists.has(key)) lists.set(key, [])
      lists.get(key).push(value)
      if (key === 'pending-updates-list' && docUpdater === 'current') {
        lists.get(key).length = 0
        setImmediate(() => processQueue(value))
      }
      return lists.get(key).length
    },
    async lRem(key, count, value) {
      const list = lists.get(key) || []
      const i = list.indexOf(value)
      if (i === -1) return 0
      list.splice(i, 1)
      return 1
    },
    duplicate() {
      const sub = {
        channels: [],
        on() {},
        async connect() {},
        async subscribe(channels, listener) {
          sub.channels = channels
          sub.listener = listener
          subscribers.add(sub)
        },
        destroy() {
          subscribers.delete(sub)
        },
      }
      return sub
    },
  }

  const overleaf = new Overleaf({
    mongoUrl: 'mongodb://127.0.0.1:1/x',
    editConfirmMs: 200,
    editErrorGraceMs: 50,
  })
  overleaf.shared.redis = redis
  const view = overleaf.forUser(new ObjectId())
  view.setCalls = []
  view.setDocText = async (p, d, newText) => {
    view.setCalls.push(newText)
    doc.text = newText
    doc.version++
  }
  view.getDoc = async (p, d, { fromVersion } = {}) => ({
    lines: doc.text.split('\n'),
    version: doc.version,
    type,
    ops: fromVersion != null ? doc.ops.filter(o => o.v >= fromVersion) : undefined,
  })
  return { view, doc, redis, subscribers }
}

test('an edit is queued as an operation on the version read and confirmed', async () => {
  const { view, doc, redis, subscribers } = fakeOverleaf({ text: 'Hello world\nsecond line' })
  const read = await view.getDoc(projectId, docId)
  const result = await view.changeDocText(projectId, docId, read, 'Hello Overleaf\nsecond line')
  assert.equal(result, 'ot')
  assert.equal(doc.text, 'Hello Overleaf\nsecond line')
  assert.deepEqual(view.setCalls, [])
  assert.equal(subscribers.size, 0, 'subscription closed')

  const [[queueKey, raw], [listKey, marker]] = redis.pushed
  assert.equal(queueKey, `PendingProjectUpdates:{${projectId}}`)
  assert.equal(listKey, 'pending-updates-list')
  assert.equal(marker, projectId)
  const update = JSON.parse(raw)
  assert.equal(update.doc, docId)
  assert.equal(update.v, 10)
  assert.equal(update.meta.user_id, view.userId.toString())
  assert.match(update.meta.source, /^overleaf-mcp-[0-9a-f]{16}$/)
  assert.match(update.hash, /^[0-9a-f]{40}$/)
})

test('text typed between reading and writing is kept', async () => {
  const { view, doc } = fakeOverleaf({ text: 'Alpha beta gamma' })
  const read = await view.getDoc(projectId, docId)
  // The edit is computed on the text as read …
  const edited = read.lines.join('\n').replace('gamma', 'delta')
  // … while somebody types at the start in that very moment
  doc.type(0, 'X')
  await view.changeDocText(projectId, docId, read, edited)
  assert.equal(doc.text, 'XAlpha beta delta')
})

test('without an operation queue reader the change is taken back and written whole', async () => {
  const { view, doc } = fakeOverleaf({ text: 'one', docUpdater: 'old' })
  const read = await view.getDoc(projectId, docId)
  const result = await view.changeDocText(projectId, docId, read, 'two')
  assert.equal(result, 'set')
  assert.deepEqual(view.setCalls, ['two'])
  assert.equal(doc.text, 'two')
  // Remembered: the next edit goes straight to the whole-document path
  assert.equal(view.shared.otUnavailable, true)
  assert.equal(await view.changeDocText(projectId, docId, await view.getDoc(projectId, docId), 'three'), 'set')
})

test('an error from document-updater is reported, nothing is written', async () => {
  const { view, doc } = fakeOverleaf({ text: 'one', reject: 'Delete component does not match' })
  const read = await view.getDoc(projectId, docId)
  await assert.rejects(
    view.changeDocText(projectId, docId, read, 'two'),
    err => err instanceof OverleafError && /rejected the change: Delete component/.test(err.message)
  )
  assert.equal(doc.text, 'one')
  assert.deepEqual(view.setCalls, [])
})

test('falls back to writing the whole document without Redis or for other doc types', async () => {
  const noRedis = fakeOverleaf({ text: 'a' })
  noRedis.view.shared.redis = null
  noRedis.view.config.redisUrl = 'redis://127.0.0.1:1'
  assert.equal(await noRedis.view.changeDocText(projectId, docId, await noRedis.view.getDoc(projectId, docId), 'b'), 'set')
  assert.equal(noRedis.view.shared.otUnavailable, undefined, 'Redis being down is not remembered')

  const historyOt = fakeOverleaf({ text: 'a', type: 'history-ot' })
  assert.equal(await historyOt.view.changeDocText(projectId, docId, await historyOt.view.getDoc(projectId, docId), 'b'), 'set')

  const off = fakeOverleaf({ text: 'a' })
  off.view.config.otEdits = false
  assert.equal(await off.view.changeDocText(projectId, docId, await off.view.getDoc(projectId, docId), 'b'), 'set')
})

test('read-only keys cannot change documents this way either', async () => {
  const overleaf = new Overleaf({ mongoUrl: 'mongodb://127.0.0.1:1/x' })
  const view = overleaf.forUser(new ObjectId(), { readOnly: true })
  await assert.rejects(view.changeDocText(projectId, docId, { lines: ['a'], version: 1 }, 'b'), /read-only/)
})

test('an operation the caller built is sent as it is, a wrong one is replaced', async () => {
  const { view, redis } = fakeOverleaf({ text: 'aaa bbb aaa' })
  const read = await view.getDoc(projectId, docId)
  // Replace the second "aaa": a diff of the whole text could pick either
  const known = [{ p: 8, d: 'aaa' }, { p: 8, i: 'ccc' }]
  await view.changeDocText(projectId, docId, read, 'aaa bbb ccc', known)
  assert.deepEqual(JSON.parse(redis.pushed[0][1]).op, known)

  const second = fakeOverleaf({ text: 'one two' })
  const wrong = [{ p: 0, d: 'xyz' }]
  await second.view.changeDocText(projectId, docId, await second.view.getDoc(projectId, docId), 'one three', wrong)
  assert.equal(second.doc.text, 'one three')
})

test('a tracked change carries the seed for its ids, others do not', async () => {
  const { view, redis } = fakeOverleaf({ text: 'one' })
  await view.changeDocText(projectId, docId, await view.getDoc(projectId, docId), 'two', null, { trackChanges: true })
  await view.changeDocText(projectId, docId, await view.getDoc(projectId, docId), 'three')
  const metas = redis.pushed.filter(([key]) => key.startsWith('Pending')).map(([, raw]) => JSON.parse(raw).meta)
  assert.match(metas[0].tc, /^[0-9a-f]{18}$/)
  assert.equal('tc' in metas[1], false)
})

test('a tracked change that document-updater does not take is an error, not an unmarked change', async () => {
  const { view, doc } = fakeOverleaf({ text: 'one', docUpdater: 'old' })
  const read = await view.getDoc(projectId, docId)
  await assert.rejects(
    view.changeDocText(projectId, docId, read, 'two', null, { trackChanges: true }),
    /could not be recorded as a tracked change/
  )
  assert.equal(doc.text, 'one')
  assert.deepEqual(view.setCalls, [])
})

test('two tracked changes in the same second get different ids', async () => {
  const { view, redis } = fakeOverleaf({ text: 'one' })
  for (const next of ['two', 'three']) {
    await view.changeDocText(projectId, docId, await view.getDoc(projectId, docId), next, null, { trackChanges: true })
  }
  const [a, b] = redis.pushed.filter(([key]) => key.startsWith('Pending')).map(([, raw]) => JSON.parse(raw).meta.tc)
  assert.notEqual(a, b, 'accepting one change would accept the other as well')
})

test('a tracked change that is announced but not stored is an error', async () => {
  const { view, doc } = fakeOverleaf({ text: 'one', rejectWhenStoring: 'ranges are too large' })
  await assert.rejects(
    view.changeDocText(projectId, docId, await view.getDoc(projectId, docId), 'two', null, { trackChanges: true }),
    err => err instanceof OverleafError && /rejected the change: ranges are too large.*at most 2000 tracked changes/.test(err.message)
  )
  assert.equal(doc.text, 'one')
  assert.deepEqual(view.setCalls, [])
})

test('a stored tracked change is confirmed', async () => {
  const { view, doc } = fakeOverleaf({ text: 'one' })
  assert.equal(await view.changeDocText(projectId, docId, await view.getDoc(projectId, docId), 'two', null, { trackChanges: true }), 'ot')
  assert.equal(doc.text, 'two')
})

test('the limit of tracked changes is explained', async () => {
  const { view } = fakeOverleaf({ text: 'one', rejectWhenStoring: 'too many comments or tracked changes' })
  await assert.rejects(
    view.changeDocText(projectId, docId, await view.getDoc(projectId, docId), 'two', null, { trackChanges: true }),
    /tracked changes\. Nothing was changed\. A document holds at most 2000/
  )
})
