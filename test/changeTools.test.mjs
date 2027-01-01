// Tracked changes: what the list shows, who may decide, and that rejecting
// gives back exactly the text from before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { Overleaf, OverleafError } from '../src/overleaf.js'
import { registerChangeTools, rejectOp } from '../src/changeTools.js'
import { applyTextOp } from '../src/textops.js'
import { collectTools } from './helpers.mjs'

const A = 'a'.repeat(24)
const B = 'b'.repeat(24)
const C = 'c'.repeat(24)

test('rejectOp: a replaced word comes back, also when only one half is rejected', () => {
  const now = 'foo quux baz' // was: foo bar baz
  const inserted = { op: { p: 4, i: 'quux' } }
  const deleted = { op: { p: 8, d: 'bar' } }
  const reject = (...changes) => applyTextOp(now, rejectOp(now, changes))
  assert.equal(reject(inserted, deleted), 'foo bar baz')
  assert.equal(reject(inserted), 'foo  baz')
  assert.equal(reject(deleted), 'foo quuxbar baz')
  assert.ok(rejectOp(now, [inserted, deleted]).every(part => part.u === true))
})

test('rejectOp: deletions at the start of and inside an insertion', () => {
  const now = 'x NEW y'
  const changes = [{ op: { p: 2, d: 'one ' } }, { op: { p: 2, d: 'two ' } }, { op: { p: 2, i: 'NEW' } }, { op: { p: 4, d: 'mid' } }]
  assert.equal(applyTextOp(now, rejectOp(now, changes)), 'x one two mid y')
  assert.throws(() => rejectOp('x OLD y', [{ op: { p: 2, i: 'NEW' } }]), /changed meanwhile/)
})

function setup({ access = 'owner', trackChanges = true, readOnlyKey = false, fail } = {}) {
  const calls = []
  const user = new ObjectId().toString()
  const metadata = { user_id: user, ts: '2026-12-31T10:00:00.000Z' }
  const docs = {
    d1: {
      lines: ['Intro', 'We clearly show X.'],
      version: 3,
      ranges: { changes: [{ id: A, op: { p: 9, i: 'clearly ' }, metadata }, { id: B, op: { p: 23, d: ' today' }, metadata }] },
    },
    d2: { lines: ['End'], version: 1, ranges: { changes: [{ id: C, op: { p: 0, d: 'The ' }, metadata: {} }] } },
    d3: { lines: ['nothing'], version: 1 },
  }
  const overleaf = {
    config: { trackChanges },
    getProject: async () => ({ _id: 'p1', name: 'P', _access: access }),
    assertKeyMayChange() {
      if (readOnlyKey) throw new OverleafError('This key is read-only.')
    },
    tree: () => ['d1', 'd2', 'd3'].map(id => ({ type: 'doc', id, path: `${id}.tex` })),
    findEntry: (_, path) => overleaf.tree().find(entry => entry.path === path),
    getDoc: async (_, id) => docs[id],
    getUsersById: async () => new Map([[user, { first_name: 'Anna' }]]),
    acceptChanges: async (...args) => calls.push(['accept', ...args]),
    rejectChanges: async (...args) => {
      if (args[1] === fail) throw new OverleafError('no luck')
      calls.push(['reject', ...args])
    },
  }
  return { call: collectTools(server => registerChangeTools(server, overleaf)), calls }
}

test('list_tracked_changes: place, kind, text, context, author', async () => {
  const { call } = setup()
  const { changes, note } = await call('list_tracked_changes', { project: 'P' })
  assert.equal(note, undefined)
  assert.deepEqual(changes[0], {
    id: A, file: 'd1.tex', line: 2, kind: 'inserted', text: 'clearly ', context: 'We […]show X.', author: 'Anna', at: '2026-12-31 10:00 UTC',
  })
  assert.deepEqual([changes[1].kind, changes[1].text, changes[1].context], ['deleted', ' today', 'We clearly show X[…].'])
  assert.deepEqual([changes[2].file, changes[2].author, changes[2].at], ['d2.tex', 'unknown', undefined])
  assert.match(await call('list_tracked_changes', { project: 'P', path: 'd3.tex' }), /No tracked changes/)
  await assert.rejects(call('list_tracked_changes', { project: 'P', path: 'no.tex' }), /File not found/)
})

test('accepting and rejecting go to the right documents', async () => {
  const { call, calls } = setup()
  assert.equal(await call('accept_tracked_changes', { project: 'P', change_ids: [A, C] }), 'Accepted 1 change in d1.tex, 1 change in d2.tex.')
  assert.deepEqual(calls, [['accept', 'p1', 'd1', [A]], ['accept', 'p1', 'd2', [C]]])
  calls.length = 0
  await call('reject_tracked_changes', { project: 'P', change_ids: [A, B] })
  const [[, , docId, doc, op]] = calls
  assert.equal(docId, 'd1')
  assert.equal(applyTextOp(doc.lines.join('\n'), op), 'Intro\nWe show X today.')
})

test('nothing happens without the right, with an old list, or without track changes', async () => {
  for (const tool of ['accept_tracked_changes', 'reject_tracked_changes']) {
    for (const [options, ids, message] of [
      [{ access: 'review' }, [A], /review access/],
      [{ access: 'readOnly' }, [A], /readOnly access/],
      [{ readOnlyKey: true }, [A], /read-only/],
      [{ trackChanges: false }, [A], /not set up/],
      [{}, [A, 'd'.repeat(24)], /No such change.*Nothing was changed/],
    ]) {
      const { call, calls } = setup(options)
      await assert.rejects(call(tool, { project: 'P', change_ids: ids }), message)
      assert.deepEqual(calls, [])
    }
  }
  await assert.rejects(
    setup({ fail: 'd2' }).call('reject_tracked_changes', { project: 'P', change_ids: [A, C] }),
    /Rejected 1 change in d1\.tex, but not in d2\.tex: no luck/
  )
})

test('accepting tells document-updater and open editors; a refused rejection writes nothing else', async t => {
  const view = new Overleaf({ mongoUrl: 'mongodb://127.0.0.1:1/x', docUpdaterUrl: 'http://du' }).forUser(new ObjectId())
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    requests.push([init.method ?? 'GET', String(url), init.body])
    return new Response('{}', { status: 200 })
  })
  const events = []
  view.publishEditorEvent = async (...args) => events.push(args)
  await view.acceptChanges('p1', 'd1', [A])
  assert.deepEqual(requests, [['POST', 'http://du/project/p1/doc/d1/change/accept', JSON.stringify({ change_ids: [A] })]])
  assert.deepEqual(events, [['p1', 'accept-changes', 'd1', [A]]])

  requests.length = 0
  const doc = { lines: ['a NEW b'], version: 4 }
  const op = rejectOp('a NEW b', [{ op: { p: 2, i: 'NEW ' } }])
  let sent
  view.submitTextOp = async (...args) => (sent = args)
  await view.rejectChanges('p1', 'd1', doc, op)
  assert.deepEqual(sent.slice(0, 4), ['p1', 'd1', 4, op])
  view.submitTextOp = async () => {
    throw new OverleafError('Overleaf rejected the change')
  }
  await assert.rejects(view.rejectChanges('p1', 'd1', doc, op), /rejected the change/)
  assert.deepEqual(requests, [])
})
