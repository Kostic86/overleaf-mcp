// The compile request: every doc and file of the project, fetched one after another
// (document-updater is much slower with several requests for one project at once).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { Overleaf } from '../src/overleaf.js'

function project() {
  const doc = name => ({ _id: new ObjectId(), name })
  const main = doc('main.tex')
  return {
    _id: new ObjectId(),
    rootDoc_id: main._id,
    rootFolder: [{
      docs: [main, doc('refs.bib')],
      fileRefs: [{ _id: new ObjectId(), name: 'logo.png', hash: 'h1', created: '2026-01-01T00:00:00Z' }],
      folders: [{
        _id: new ObjectId(),
        name: 'chapters',
        docs: Array.from({ length: 20 }, (_, i) => doc(`ch${i}.tex`)),
        fileRefs: [],
        folders: [],
      }],
    }],
  }
}

function fakeView() {
  const view = new Overleaf({ mongoUrl: 'mongodb://127.0.0.1:1/x', compileTimeoutSeconds: 60 }).forUser(new ObjectId())
  view.running = 0
  view.most = 0
  view.fetched = 0
  view.getDocText = async (p, id) => {
    view.fetched++
    view.running++
    view.most = Math.max(view.most, view.running)
    await new Promise(resolve => setTimeout(resolve, 5))
    view.running--
    return `text of ${id}`
  }
  view.blobUrl = async (p, hash) => `http://filestore/${hash}`
  return view
}

test('all docs and files are in the request, in project order, fetched one at a time', async () => {
  const p = project()
  const view = fakeView()
  const { request, rootResourcePath } = await view.buildCompileRequest(p)
  const resources = request.compile.resources
  assert.equal(rootResourcePath, 'main.tex')
  assert.deepEqual(
    resources.map(r => r.path),
    ['main.tex', 'refs.bib', 'logo.png', ...Array.from({ length: 20 }, (_, i) => `chapters/ch${i}.tex`)]
  )
  assert.equal(resources[0].content, `text of ${p.rootFolder[0].docs[0]._id}`)
  assert.deepEqual(resources[2], { path: 'logo.png', url: 'http://filestore/h1', modified: Date.parse('2026-01-01T00:00:00Z') })
  assert.equal(view.most, 1)
})

test('a missing main file is reported before anything is fetched', async () => {
  const view = fakeView()
  await assert.rejects(view.buildCompileRequest(project(), { rootPath: 'nope.tex' }), /Main file not found/)
  await assert.rejects(view.buildCompileRequest(project(), { compiler: 'word' }), /Unknown compiler/)
  assert.equal(view.fetched, 0)
})
