// Comments of the review panel: where a quote is found, who may do what, and
// that a comment never ends up as a message without its place in the text.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { Overleaf, OverleafError } from '../src/overleaf.js'
import { findQuote, registerCommentTools } from '../src/commentTools.js'
import { collectTools } from './helpers.mjs'

const T1 = 'a'.repeat(24)
const T2 = 'b'.repeat(24)

test('findQuote: once, once on the given line, or a clear refusal', () => {
  const content = 'one two\nthree two\nfour'
  assert.equal(findQuote(content, 'three', undefined), 8)
  assert.equal(findQuote(content, 'two', 2), 14)
  assert.throws(() => findQuote(content, 'two'), /occurs 2 times\. Quote more of the text, or give line/)
  assert.throws(() => findQuote(content, 'two', 3), /does not occur starting on line 3 \(it occurs 2 times elsewhere\)/)
  assert.throws(() => findQuote(content, 'five'), /does not occur\. Quote/)
})

/** A project with main.tex holding two comments, T1 open and T2 resolved. */
function setup({ access = 'owner', trackChanges = true, readOnlyKey = false, firstAuthor } = {}) {
  const me = new ObjectId()
  const text = 'Intro line\nWe show that X holds.\nEnd'
  const calls = []
  const threads = {
    [T1]: { messages: [{ id: 'm1', content: 'Cite this?', timestamp: Date.UTC(2026, 11, 31, 10), user_id: String(firstAuthor ?? me) }] },
    [T2]: { messages: [{ id: 'm2', content: 'Typo', timestamp: 0, user_id: String(me) }], resolved: true, resolved_by_user_id: String(me) },
  }
  const overleaf = {
    config: { trackChanges },
    userId: me,
    getProject: async () => ({ _id: 'p1', name: 'P', _access: access }),
    assertKeyMayChange() {
      if (readOnlyKey) throw new OverleafError('This key is read-only.')
    },
    canChat: () => access !== 'tokenReadOnly',
    tree: () => [{ type: 'doc', path: 'main.tex', id: 'd1' }, { type: 'file', path: 'fig.png', id: 'f1' }],
    findEntry: (_, path) => overleaf.tree().find(e => e.path === path),
    getDoc: async () => ({
      lines: text.split('\n'),
      version: 3,
      ranges: { comments: [{ id: T1, op: { c: 'X holds', p: 24, t: T1 } }, { id: T2, op: { c: 'End', p: 33, t: T2 } }] },
    }),
    getDocText: async () => text,
    getThreads: async () => threads,
    getUsersById: async () => new Map([[String(me), { first_name: 'Anna', last_name: 'A', email: 'a@x' }]]),
    addComment: async (...args) => (calls.push(['add', ...args]), T2),
    sendCommentMessage: async (...args) => (calls.push(['reply', ...args]), { live: true }),
    setThreadResolved: async (...args) => calls.push(['resolve', ...args]),
  }
  return { call: collectTools(server => registerCommentTools(server, overleaf)), calls }
}

test('list_comments gives file, line, text and messages; resolved ones only on request', async () => {
  const { call } = setup()
  const open = await call('list_comments', { project: 'P' })
  assert.deepEqual(open, [
    {
      id: T1,
      file: 'main.tex',
      line: 2,
      text: 'X holds',
      messages: [{ author: 'Anna A', at: '2026-12-31 10:00 UTC', content: 'Cite this?' }],
    },
  ])
  const all = await call('list_comments', { project: 'P', include_resolved: true })
  assert.equal(all.length, 2)
  assert.equal(all[1].resolved, 'by Anna A')
  assert.equal(all[1].line, 3)
})

test('add_comment finds the place and refuses where Overleaf would', async () => {
  const { call, calls } = setup()
  assert.match(await call('add_comment', { project: 'P', path: 'main.tex', quote: 'show that', content: 'AI review: why?' }), /line 2/)
  assert.deepEqual(calls[0], ['add', 'p1', 'd1', { position: 14, quote: 'show that', content: 'AI review: why?' }])

  await assert.rejects(setup({ access: 'readOnly' }).call('add_comment', { project: 'P', path: 'main.tex', quote: 'X', content: 'c' }), /readOnly access/)
  await assert.rejects(setup({ trackChanges: false }).call('add_comment', { project: 'P', path: 'main.tex', quote: 'X', content: 'c' }), /not set up/)
  await assert.rejects(setup({ readOnlyKey: true }).call('add_comment', { project: 'P', path: 'main.tex', quote: 'X', content: 'c' }), /read-only/)
  await assert.rejects(setup().call('add_comment', { project: 'P', path: 'fig.png', quote: 'X', content: 'c' }), /not a text document/)
  // A reviewer may comment
  await setup({ access: 'review' }).call('add_comment', { project: 'P', path: 'main.tex', quote: 'Intro', content: 'c' })
})

test('reply_to_comment needs a comment that exists', async () => {
  const { call, calls } = setup({ access: 'readOnly' })
  assert.match(await call('reply_to_comment', { project: 'P', thread_id: T1, content: 'Done' }), /main\.tex, line 2/)
  assert.deepEqual(calls[0], ['reply', 'p1', T1, 'Done'])
  await assert.rejects(call('reply_to_comment', { project: 'P', thread_id: 'c'.repeat(24), content: 'x' }), /No comment/)
})

test('resolve_comment: editors always, reviewers only their own, nothing twice', async () => {
  const { call, calls } = setup()
  assert.match(await call('resolve_comment', { project: 'P', thread_id: T1 }), /^Resolved/)
  assert.deepEqual(calls[0], ['resolve', 'p1', 'd1', T1, true])
  assert.match(await call('resolve_comment', { project: 'P', thread_id: T2 }), /already resolved/)
  assert.match(await call('resolve_comment', { project: 'P', thread_id: T2, reopen: true }), /^Reopened/)

  await setup({ access: 'review' }).call('resolve_comment', { project: 'P', thread_id: T1 })
  await assert.rejects(
    setup({ access: 'review', firstAuthor: new ObjectId() }).call('resolve_comment', { project: 'P', thread_id: T1 }),
    /review access/
  )
  await assert.rejects(setup({ access: 'readOnly' }).call('resolve_comment', { project: 'P', thread_id: T1 }), /readOnly access/)
})

test('addComment sends the first message, then a comment op; a refused op takes the message back', async t => {
  const view = new Overleaf({ mongoUrl: 'mongodb://127.0.0.1:1/x', chatUrl: 'http://chat', docUpdaterUrl: 'http://du' }).forUser(new ObjectId())
  view.getDoc = async () => ({ lines: ['We show that X holds.'], version: 7 })
  view.getUser = async () => ({ first_name: 'Anna' })
  view.publishEditorEvent = async () => true
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    requests.push([init.method ?? 'GET', String(url)])
    return new Response('{"id":"m1"}', { status: 200 })
  })
  let submitted
  view.submitTextOp = async (...args) => (submitted = args)
  const id = await view.addComment('p1', 'd1', { position: 13, quote: 'X holds', content: 'Why?' })
  assert.match(id, /^[0-9a-f]{18}000001$/)
  assert.deepEqual(requests, [['POST', `http://chat/project/p1/thread/${id}/messages`]])
  assert.deepEqual(submitted.slice(0, 4), ['p1', 'd1', 7, [{ c: 'X holds', p: 13, t: id }]])
  assert.deepEqual(submitted[6], { confirmStored: true })

  view.submitTextOp = async () => {
    throw new OverleafError('Overleaf rejected the change: ranges are too large.')
  }
  requests.length = 0
  await assert.rejects(view.addComment('p1', 'd1', { position: 13, quote: 'X holds', content: 'Why?' }), /ranges are too large/)
  assert.equal(requests[1][0], 'DELETE')

  await assert.rejects(view.addComment('p1', 'd1', { position: 0, quote: 'X holds', content: 'Why?' }), /changed meanwhile/)
})
