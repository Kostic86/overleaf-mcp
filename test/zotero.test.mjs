import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { ZoteroClient, ZoteroStore, pinnedKey } from '../src/zotero.js'
import { registerZoteroTools } from '../src/zoteroTools.js'
import { zoteroSection } from '../src/keysPage.js'
import { collectTools, fakeOverleaf } from './helpers.mjs'

const work = (key, data, bibtex) => ({ key, meta: { creatorSummary: 'X' }, data: { key, itemType: 'journalArticle', ...data }, bibtex, biblatex: bibtex?.replace('journal =', 'journaltitle =') })
const ITEMS = [
  work('AAAA1111', { title: 'Deep learning', DOI: '10.1038/nature14539' }, '\n@article{lecun_deep_2015,\n\ttitle = {Deep learning},\n\tdoi = {10.1038/nature14539},\n\tabstract = {Long {text}},\n\tfile = {/home/me/x.pdf},\n\tjournal = {Nature},\n\tauthor = {LeCun, Yann and Bengio, Yoshua},\n\tyear = {2015},\n}\n'),
  work('BBBB2222', { title: 'Pinned', extra: 'tex: x\nCitation Key: myKey2020' }, '@book{x, title = {Pinned}, author={B, C}, year={2020}}'),
  { key: 'CCCC3333', data: { itemType: 'note', note: 'secret' } },
]

/** Answers like api.zotero.org for one user with one group. */
function fakeZotero(calls = []) {
  return async (url, { headers }) => {
    calls.push(String(url))
    const json = (data, total) => new Response(JSON.stringify(data), { headers: { 'total-results': String(total ?? data.length) } })
    const path = new URL(url).pathname
    if (headers['Zotero-API-Key'] !== 'goodkey123') return new Response('Forbidden', { status: 403 })
    if (path === '/keys/current') return json({ userID: 7, username: 'ann', access: { user: { library: true }, groups: { all: { library: true, write: false } } } })
    if (path === '/users/7/groups') return json([{ id: 42, data: { name: 'Lab' } }, { id: 43, data: { name: 'Closed' } }])
    if (path.startsWith('/groups/43')) return new Response('', { status: 403 })
    if (path.endsWith('/collections')) return json(path.startsWith('/users') ? [{ key: 'COLL0001', data: { name: 'Thesis' }, meta: { numItems: 2 } }, { key: 'COLL0002', data: { name: 'Ch 1', parentCollection: 'COLL0001' }, meta: {} }] : [])
    if (path === '/users/7/items') return json(ITEMS.filter(i => new URL(url).searchParams.get('itemKey').split(',').includes(i.key)))
    if (path.startsWith('/users/7/')) return json(ITEMS)
    return json([])
  }
}

function fakeDb() {
  const docs = new Map()
  return {
    docs,
    collection: () => ({
      updateOne: async ({ _id }, { $set }) => docs.set(String(_id), { _id, ...$set }),
      findOne: async ({ _id }) => docs.get(String(_id)) || null,
      deleteOne: async ({ _id }) => docs.delete(String(_id)),
    }),
  }
}

test('ZoteroStore encrypts keys, bound to the user and the server token', async () => {
  const db = fakeDb()
  const user = new ObjectId()
  const store = new ZoteroStore(db, 'token-1')
  await store.save(user, 'goodkey123', { zoteroUserId: 7, username: 'ann', canWrite: false })
  assert.ok(!JSON.stringify([...db.docs.values()]).includes('goodkey123'))
  assert.equal((await store.get(user)).apiKey, 'goodkey123')
  assert.equal((await new ZoteroStore(db, 'token-2').get(user)).apiKey, null)
  assert.equal(store.decrypt(db.docs.get(String(user)).key, new ObjectId()), null)
  await store.remove(user)
  assert.equal(await store.get(user), null)
})

test('whoAmI, collections and retry after 429', async () => {
  const fetchFn = fakeZotero()
  const client = new ZoteroClient({ apiKey: 'goodkey123', zoteroUserId: 7, fetchFn })
  assert.deepEqual(await client.whoAmI(), { zoteroUserId: 7, username: 'ann', canRead: true, canWrite: false })
  assert.deepEqual((await client.collections(await client.library())).map(c => c.path), ['Thesis', 'Thesis/Ch 1'])
  assert.equal((await client.collection(await client.library(), 'ch 1')).key, 'COLL0002')
  await assert.rejects(client.library('Nope'), /Available: My Library, Lab/)
  await assert.rejects(new ZoteroClient({ apiKey: 'bad', fetchFn }).whoAmI(), e => e.code === 'forbidden')
  let n = 0
  const busy = async (...args) => (n++ === 0 ? new Response('', { status: 429 }) : fetchFn(...args))
  assert.equal((await new ZoteroClient({ apiKey: 'goodkey123', fetchFn: busy, pauseMs: 1 }).whoAmI()).username, 'ann')
})

test('pinnedKey reads the key of Zotero and Better BibTeX', () => {
  assert.equal(pinnedKey({ data: { extra: 'Citation Key: a:b_1' } }), 'a:b_1')
  assert.equal(pinnedKey({ data: { citationKey: 'native' } }), 'native')
  assert.equal(pinnedKey({ data: { extra: 'Citation Key: bad,key' } }), null)
  assert.equal(pinnedKey({ data: {} }), null)
})

async function setup(docs, { connected = true } = {}) {
  const user = new ObjectId()
  const store = new ZoteroStore(fakeDb(), 'token')
  if (connected) await store.save(user, 'goodkey123', { zoteroUserId: 7, username: 'ann', canWrite: false })
  const overleaf = fakeOverleaf(docs)
  overleaf.findEntry = (_, path) => (path in docs ? { type: 'doc', path, id: path } : null)
  overleaf.putContents = async (_, path, buffer) => { docs[path] = buffer.toString() }
  const calls = []
  const call = collectTools(s =>
    registerZoteroTools(s, overleaf, { store, userId: user, fetchFn: fakeZotero(calls), config: { zoteroUrl: 'https://z.example', publicUrl: 'https://o.example' } })
  )
  return { call, calls }
}

test('search covers all readable libraries and leaves out notes', async () => {
  const { call } = await setup({})
  const found = await call('search_zotero', { query: 'deep' })
  assert.deepEqual(found.map(l => l.library), ['My Library'])
  assert.deepEqual(found[0].items.map(i => [i.key, i.citationKey]), [['AAAA1111', undefined], ['BBBB2222', 'myKey2020']])
  await assert.rejects(call('search_zotero', { query: 'x', library: 'Closed' }), /does not accept/)
  const libs = await call('list_zotero_libraries', {})
  assert.deepEqual(libs.map(l => l.library), ['My Library', 'Lab', 'Closed'])
})

test('import adds new works once, without private fields', async () => {
  const docs = { 'main.tex': '\\bibliography{refs}', 'refs.bib': '@article{mine, title={Something}, year={1999}}\n' }
  const { call } = await setup(docs)
  const first = await call('import_from_zotero', { project: 'P', items: ['AAAA1111', 'BBBB2222', 'ZZZZ9999'] })
  assert.deepEqual(first.results.map(r => [r.item, r.key, r.status]), [
    ['AAAA1111', 'lecun2015', 'added'],
    ['BBBB2222', 'myKey2020', 'added'],
    ['ZZZZ9999', undefined, 'not found in My Library'],
  ])
  assert.ok(docs['refs.bib'].startsWith('@article{mine'))
  assert.ok(docs['refs.bib'].includes('journal = {Nature}'))
  assert.ok(!/abstract|\/home\/me/.test(docs['refs.bib']))
  const again = await call('import_from_zotero', { project: 'P', collection: 'Thesis' })
  assert.deepEqual(again.results.map(r => r.status), ['already in the file', 'already in the file'])
  assert.equal(docs['refs.bib'].match(/@/g).length, 3)
  await assert.rejects(call('import_from_zotero', { project: 'P' }), /either items or collection/)
})

test('a biblatex project gets biblatex entries, and a missing .bib file is created', async () => {
  const docs = { 'main.tex': '\\usepackage{biblatex}\\addbibresource{references.bib}' }
  const { call } = await setup(docs)
  await call('import_from_zotero', { project: 'P', items: ['AAAA1111'] })
  assert.ok(docs['references.bib'].includes('journaltitle = {Nature}'))
})

test('without a connection the tools say where to connect', async () => {
  const { call } = await setup({}, { connected: false })
  await assert.rejects(call('search_zotero', {}), /https:\/\/o\.example\/mcp\/keys/)
})

test('zoteroSection never shows the key and escapes the name', () => {
  const config = { displayTimeZone: 'UTC' }
  const html = zoteroSection({ account: { username: '<b>', apiKey: 'goodkey123', connectedAt: new Date(), canWrite: true }, token: 't', config })
  assert.ok(!html.includes('goodkey123'))
  assert.ok(html.includes('&lt;b&gt;'))
  assert.ok(html.includes('darf auch schreiben'))
  assert.ok(zoteroSection({ account: null, token: 't', config }).includes('zotero.org/settings/keys/new'))
})

test('compare_with_zotero says what is there, what is missing and what has no entry', async () => {
  const docs = {
    'main.tex': '\\bibliography{refs}\\cite{lecun}\\cite{myKey2020}\\cite{gone}',
    'refs.bib': '@article{lecun, title={Deep learning}, doi={https://doi.org/10.1038/NATURE14539}, year={2015}}\n@book{own, title={Not in Zotero}, year={2001}}\n',
  }
  const { call } = await setup(docs)
  const out = await call('compare_with_zotero', { project: 'P', abstracts: true })
  assert.deepEqual(out.counts, { inProject: 1, missingFromProject: 1, notInZotero: 1, citedWithoutEntry: 2 })
  assert.deepEqual(out.inProject, [{ item: 'AAAA1111', key: 'lecun', title: 'Deep learning', cited: true }])
  assert.deepEqual(out.missingFromProject.map(w => w.key), ['BBBB2222'])
  assert.deepEqual(out.notInZotero, [{ key: 'own', title: 'Not in Zotero', file: 'refs.bib' }])
  assert.deepEqual(out.citedWithoutEntry.map(c => [c.key, c.zotero?.item]), [['myKey2020', 'BBBB2222'], ['gone', undefined]])
  assert.deepEqual(out.bibFiles, ['refs.bib'])
  assert.equal(out.zotero.looked_at, 2)
  const part = await call('compare_with_zotero', { project: 'P', collection: 'Thesis' })
  assert.ok(part.notInZoteroNote && !part.notInZotero)
})

test('search_zotero with a project marks works that are already there', async () => {
  const docs = { 'main.tex': '', 'refs.bib': '@book{p, title={{Pinned}}}\n' }
  const { call } = await setup(docs)
  const found = await call('search_zotero', { project: 'P' })
  assert.deepEqual(found[0].items.map(i => [i.key, i.inProject]), [['AAAA1111', undefined], ['BBBB2222', 'p']])
})
