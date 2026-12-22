import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { CompileStore, MAX_LOG_CHARS, trimLog } from '../src/compileStore.js'
import { fetchLastPdf } from '../src/tools.js'
import { OverleafError } from '../src/overleaf.js'

/** Just enough of a MongoDB collection for the store. */
function fakeDb() {
  const docs = new Map()
  const collection = {
    async createIndex() {},
    async replaceOne(filter, doc) {
      docs.set(filter._id, { _id: filter._id, ...doc })
    },
    async findOne(filter) {
      return docs.get(filter._id) || null
    },
  }
  return { collection: () => collection, docs }
}

test('the last compile survives a restart', async () => {
  const db = fakeDb()
  const before = new CompileStore(db)
  await before.init()
  await before.set('p1', { at: '2026-12-22T10:00:00Z', status: 'success', logText: 'log', pdfUrlPath: '/out.pdf' })

  const after = new CompileStore(db) // a new process, empty memory
  assert.deepEqual(await after.get('p1'), {
    at: '2026-12-22T10:00:00Z',
    status: 'success',
    logText: 'log',
    pdfUrlPath: '/out.pdf',
  })
  assert.equal(await after.get('p2'), null)
  assert.ok(db.docs.get('p1').savedAt instanceof Date)
})

test('very long logs keep their end', () => {
  const log = 'a'.repeat(MAX_LOG_CHARS) + 'THE END'
  const trimmed = trimLog(log)
  assert.ok(trimmed.endsWith('THE END'))
  assert.ok(trimmed.startsWith('[… beginning of the log cut, 7 characters …]'))
  assert.equal(trimLog('short'), 'short')
})

/** An Overleaf client whose compile service may have dropped old output. */
function fakeOverleaf() {
  const outputs = new Set()
  let builds = 0
  return {
    outputs,
    compiles: () => builds,
    async compile() {
      const urlPath = `/project/p/build/${++builds}/output/output.pdf`
      outputs.add(urlPath)
      return { status: 'success', logText: 'ok', outputFiles: [{ path: 'output.pdf', urlPath }] }
    },
    async fetchOutput(urlPath) {
      if (!outputs.has(urlPath)) throw new OverleafError(`Fetching ${urlPath} failed: HTTP 404`)
      return new Response(`%PDF ${urlPath}`)
    },
  }
}

test('the PDF comes from the stored compile, or from a new one when it is gone', async () => {
  const project = { _id: new ObjectId() }
  const db = fakeDb()
  const overleaf = fakeOverleaf()

  // No compile yet: compiles
  let got = await fetchLastPdf(overleaf, new CompileStore(db), project)
  assert.equal(got.compiled, true)
  assert.equal(overleaf.compiles(), 1)

  // After a restart: the stored compile, no new one
  got = await fetchLastPdf(overleaf, new CompileStore(db), project)
  assert.equal(got.compiled, false)
  assert.equal(await got.response.text(), '%PDF /project/p/build/1/output/output.pdf')
  assert.equal(overleaf.compiles(), 1)

  // The compile service cleaned up: compiles again
  overleaf.outputs.clear()
  got = await fetchLastPdf(overleaf, new CompileStore(db), project)
  assert.equal(got.compiled, true)
  assert.equal(await got.response.text(), '%PDF /project/p/build/2/output/output.pdf')
  assert.equal((await new CompileStore(db).get(project._id.toString())).pdfUrlPath, '/project/p/build/2/output/output.pdf')
})

test('a compile without PDF is reported, not retried', async () => {
  const project = { _id: new ObjectId() }
  const overleaf = {
    async compile() {
      return { status: 'failure', logText: '! Undefined control sequence.', outputFiles: [] }
    },
  }
  await assert.rejects(fetchLastPdf(overleaf, new CompileStore(), project), /produced no PDF \(status failure\)/)
})
