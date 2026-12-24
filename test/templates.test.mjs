import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { TemplateStore } from '../src/templates.js'
import { projectIdFrom, renderTemplatesPage } from '../src/templatesPage.js'
import { registerTools } from '../src/tools.js'
import { collectTools } from './helpers.mjs'

const thesis = { _id: new ObjectId(), name: 'Thesis raw', owner_ref: new ObjectId(), secret: 1 }
const gone = new ObjectId()

function store() {
  const templates = [
    { _id: thesis._id, title: 'Thesis', description: 'For students' },
    { _id: gone, title: 'Gone', description: '' },
  ]
  const collections = {
    mcpTemplates: { find: () => ({ toArray: async () => templates }) },
    projects: { find: () => ({ toArray: async () => [thesis] }), findOne: async ({ _id }) => (thesis._id.equals(_id) ? thesis : null) },
  }
  return new TemplateStore({ collection: name => collections[name] })
}

test('projectIdFrom takes ids and addresses', () => {
  const id = '6b25838c68082b04cecfc9c4'
  assert.equal(projectIdFrom(` ${id} `), id)
  assert.equal(projectIdFrom(`https://tex.example.org/project/${id}#main`), id)
  assert.equal(projectIdFrom(`https://tex.example.org/project/${id}ff`), null)
  assert.equal(projectIdFrom('My project'), null)
})

test('templates are found by title or id; deleted projects are not offered', async () => {
  const s = store()
  assert.equal((await s.open('thesis')).name, 'Thesis raw')
  assert.equal((await s.open(String(thesis._id))).name, 'Thesis raw')
  await assert.rejects(s.open('Gone'), /not found: Gone\. Available: Thesis$/)
  // Saving a project that does not exist offers nothing
  assert.equal(await s.save(gone, { title: 'x', admin: { _id: 1 } }), null)
})

test('create_project copies a template for people without access to it', async () => {
  const written = {}
  const overleaf = {
    assertKeyMayCreate: () => {},
    createProject: async name => ((written.name = name), 'new1'),
    tree: p => (p === thesis ? [{ type: 'folder', path: 'ch' }, { type: 'doc', path: 'main.tex' }, { type: 'file', path: 'logo.png' }] : []),
    rootDocPath: () => 'main.tex',
    readEntry: async (p, e) => Buffer.from(`content of ${e.path}`),
    putContents: async (id, path, buffer) => { written[path] = buffer.toString() },
    findEntry: () => ({}),
    setMainDocument: async (p, path) => { written.main = path },
    copyProjectSettings: async () => {},
    // Only the copy is opened as the user, never the template
    getProject: async id => (assert.equal(id, 'new1'), { name: 'Mine' }),
  }
  const call = collectTools(s => registerTools(s, overleaf, {}, {}, store()))
  assert.deepEqual(await call('list_templates', {}), [{ id: String(thesis._id), title: 'Thesis', description: 'For students' }])
  const result = await call('create_project', { name: 'Mine', template: 'Thesis' })
  assert.equal(result.copiedFiles, 2)
  assert.deepEqual(written, { name: 'Mine', 'main.tex': 'content of main.tex', 'logo.png': 'content of logo.png', main: 'main.tex' })
  await assert.rejects(call('create_project', { name: 'x', template: 'Thesis', main_tex: 'y' }), /either/)
  await assert.rejects(call('create_project', { name: 'x', template: 'Nope' }), /Template not found/)
})

test('the page escapes titles and marks deleted projects', async () => {
  const html = renderTemplatesPage({
    config: { token: 't', displayTimeZone: 'UTC' }, admin: { _id: 'a', email: 'a@x' }, nonce: 'n',
    templates: [{ id: '1', title: '<b>"x', description: '', project: null }],
  })
  assert.ok(!html.includes('<b>"x'))
  assert.ok(html.includes('Das Projekt gibt es nicht mehr'))
})
