import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { describeScope, isExpired } from '../src/keys.js'
import { Overleaf, OverleafError } from '../src/overleaf.js'
import { instrumentServer, summariseArgs } from '../src/usage.js'
import { argsText, keyOptions, usageTable } from '../src/keysPage.js'

const config = { mongoUrl: 'mongodb://127.0.0.1:1/x', displayTimeZone: 'Europe/Berlin' }

test('describeScope and isExpired', () => {
  assert.equal(describeScope({ readOnly: true, projectIds: [new ObjectId()] }), 'Nur lesen · 1 Projekt')
  assert.equal(describeScope({ readOnly: false, projectIds: null }), 'Lesen und ändern · alle Projekte')
  assert.equal(isExpired({ expiresAt: new Date(Date.now() - 1000) }), true)
  assert.equal(isExpired({ expiresAt: new Date(Date.now() + 60000) }), false)
  assert.equal(isExpired({ expiresAt: null }), false)
})

test('forUser limits: projects, read-only and creating', () => {
  const overleaf = new Overleaf(config)
  const user = new ObjectId()
  const allowed = new ObjectId().toString()
  const other = new ObjectId().toString()

  const unlimited = overleaf.forUser(user)
  assert.equal(unlimited.keyAllowsProject(other), true)
  unlimited.assertKeyMayChange(other)
  unlimited.assertKeyMayCreate()

  const some = overleaf.forUser(user, { readOnly: false, projectIds: [allowed] })
  assert.equal(some.keyAllowsProject(allowed), true)
  assert.equal(some.keyAllowsProject(other), false)
  some.assertKeyMayChange(allowed)
  assert.throws(() => some.assertKeyMayChange(other), OverleafError)
  assert.throws(() => some.assertKeyMayCreate(), /limited to some projects/)

  const readOnly = overleaf.forUser(user, { readOnly: true, projectIds: null })
  assert.throws(() => readOnly.assertKeyMayChange(allowed), /read-only/)
  assert.throws(() => readOnly.assertKeyMayCreate(), /read-only/)
  // The base instance is not affected by a view's limits
  assert.equal(overleaf.limits, undefined)
})

test('limited views refuse changes in every writing method', async () => {
  const overleaf = new Overleaf(config)
  const view = overleaf.forUser(new ObjectId(), { readOnly: true })
  const project = { _id: new ObjectId(), rootFolder: [{ docs: [], fileRefs: [], folders: [] }] }
  const id = project._id.toString()
  for (const call of [
    () => view.putContents(id, 'a.tex', 'x'),
    () => view.deleteContents(id, 'a.tex'),
    () => view.setDocText(id, 'd', 'x'),
    () => view.setMainDocument(project, 'a.tex'),
    () => view.setTrashed(project, true),
    () => view.sendChatMessage(id, 'hi'),
    () => view.createLabel(id, 1, 'x'),
    () => view.renameProject(project, 'x'),
    () => view.createProject('x'),
  ]) {
    await assert.rejects(call, /read-only/)
  }
})

test('summariseArgs keeps names and drops contents', () => {
  const args = summariseArgs({
    project: 'p',
    path: 'main.tex',
    content: 'secret text',
    old_text: 'a',
    new_text: 'b',
    dois: ['10.1/a', '10.2/b'],
    name: 'x'.repeat(300),
  })
  assert.deepEqual(Object.keys(args).sort(), ['dois', 'name', 'path'])
  assert.equal(args.dois, '10.1/a, 10.2/b')
  assert.equal(args.name.length, 120)
  assert.equal(argsText({ from: 'a.tex', to: 'b/a.tex' }), 'a.tex → b/a.tex')
})

function fakeServer() {
  const tools = new Map()
  return {
    tools,
    registerTool(name, definition, handler) {
      tools.set(name, handler)
    },
  }
}

const tools = [
  ['read_file', { annotations: { readOnlyHint: true } }],
  ['write_file', { annotations: { destructiveHint: true } }],
  ['post_chat_message', {}],
  ['create_project', {}],
]

test('instrumentServer hides tools a key may not use', () => {
  const cases = [
    [null, ['read_file', 'write_file', 'post_chat_message', 'create_project']],
    [{ readOnly: true, projectIds: null }, ['read_file']],
    [{ readOnly: false, projectIds: ['x'] }, ['read_file', 'write_file', 'post_chat_message']],
  ]
  for (const [key, visible] of cases) {
    const server = fakeServer()
    instrumentServer(server, { access: { user: { _id: new ObjectId() }, key }, usageLog: null })
    for (const [name, def] of tools) server.registerTool(name, def, async () => ({ content: [] }))
    assert.deepEqual([...server.tools.keys()], visible)
  }
})

test('instrumentServer logs calls without contents, also failures', async () => {
  const records = []
  const usageLog = { enabled: true, record: async e => records.push(e) }
  const server = fakeServer()
  const user = { _id: new ObjectId() }
  const keyId = new ObjectId()
  instrumentServer(server, {
    access: { user, key: { keyId, name: 'Laptop', readOnly: false, projectIds: null } },
    usageLog,
    resolveProject: async ref => ({ _id: new ObjectId(), name: `Name of ${ref}` }),
  })
  server.registerTool('write_file', {}, async () => ({ content: [{ type: 'text', text: 'ok' }] }))
  server.registerTool('read_file', { annotations: { readOnlyHint: true } }, async () => ({
    content: [{ type: 'text', text: 'Project not found: x\nmore' }],
    isError: true,
  }))
  server.registerTool('compile', { annotations: { readOnlyHint: true } }, async () => {
    throw new Error('boom')
  })
  await server.tools.get('write_file')({ project: 'Thesis', path: 'a.tex', content: 'SECRET' })
  await server.tools.get('read_file')({ project: 'x', path: 'b.tex' })
  await assert.rejects(server.tools.get('compile')({ project: 'Thesis' }))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(records.length, 3)
  const [write, read, compile] = records
  assert.equal(write.tool, 'write_file')
  assert.equal(write.ok, true)
  assert.equal(write.keyName, 'Laptop')
  assert.equal(write.projectName, 'Name of Thesis')
  assert.deepEqual(write.args, { path: 'a.tex' })
  assert.ok(!JSON.stringify(records).includes('SECRET'))
  assert.equal(read.ok, false)
  assert.equal(read.error, 'Project not found: x')
  assert.equal(compile.ok, false)
  assert.equal(compile.error, 'boom')
})

test('the server token is logged as such', async () => {
  const records = []
  const server = fakeServer()
  instrumentServer(server, {
    access: { user: { _id: new ObjectId() }, key: null },
    usageLog: { enabled: true, record: async e => records.push(e) },
  })
  server.registerTool('list_projects', { annotations: { readOnlyHint: true } }, async () => ({ content: [] }))
  await server.tools.get('list_projects')({})
  await new Promise(r => setTimeout(r, 10))
  assert.equal(records[0].keyId, 'server-token')
  assert.equal(records[0].projectRef, null)
})

test('keyOptions checks the chosen projects against the user\'s own', async () => {
  const mine = [new ObjectId().toString(), new ObjectId().toString()]
  const scoped = { listProjects: async () => mine.map(id => ({ id })) }
  assert.deepEqual(await keyOptions({ access: 'read', scope: 'all', expires: '30' }, scoped), {
    readOnly: true,
    projectIds: null,
    expiresInDays: 30,
  })
  assert.deepEqual((await keyOptions({ scope: 'some', projects: mine[0] }, scoped)).projectIds, [mine[0]])
  await assert.rejects(keyOptions({ scope: 'some', projects: [mine[0], new ObjectId().toString()] }, scoped), /gibt es nicht/)
})

test('usageTable escapes logged values', () => {
  const html = usageTable(
    [{ at: new Date(), userId: new ObjectId(), keyName: '<b>k</b>', tool: 'read_file', projectRef: '<x>', args: { path: '"a' }, ok: false, error: '<script>' }],
    config
  )
  assert.ok(!html.includes('<script>'))
  assert.ok(!html.includes('<b>k</b>'))
  assert.ok(html.includes('&lt;x&gt;'))
})
