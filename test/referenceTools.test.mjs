import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerReferenceTools } from '../src/referenceTools.js'

/** Just enough of Overleaf for the tools, on a map of path → text. */
export function fakeOverleaf(docs) {
  return {
    docs,
    getProject: async () => ({ _id: 'p1', name: 'P' }),
    rootDocPath: () => 'main.tex',
    tree: () => Object.keys(docs).map(path => ({ type: 'doc', path, id: path })),
    getDocText: async (_, id) => docs[id],
    getDoc: async (_, id) => ({ lines: docs[id].split('\n'), version: 1 }),
    changeDocText: async (_, id, doc, text) => { docs[id] = text },
  }
}

export function collectTools(register) {
  const tools = new Map()
  register({ registerTool: (name, def, handler) => tools.set(name, handler) })
  return async (name, args) => {
    const result = await tools.get(name)(args)
    const text = result.content[0].text
    if (result.isError) throw new Error(text)
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
}

const RECORD = '@article{LeCun_2015, title={Deep learning}, volume={521}, number={7553}, journal={Nature}, author={LeCun, Yann and Bengio, Yoshua}, year={2015}, pages={436–444}}'

test('complete_references fills gaps, keeps fields and refuses a wrong DOI', async t => {
  t.mock.method(globalThis, 'fetch', async url =>
    String(url).includes('missing') ? new Response('', { status: 404 }) : new Response(RECORD)
  )
  const overleaf = fakeOverleaf({
    'main.tex': '\\cite{a}\\bibliography{refs}',
    'refs.bib': `@article{a, title={Deep Learning}, year={2016}, doi={10.1038/nature14539}}
@article{wrong, title={Growth of wheat in Bavaria}, doi={10.1038/nature14539}}
@article{gone, title={X}, doi={10.1000/missing}}
@article{nodoi, title={Y}}
`,
  })
  const call = collectTools(s => registerReferenceTools(s, overleaf))
  const { results } = await call('complete_references', { project: 'P' })
  const byKey = Object.fromEntries(results.map(r => [r.key, r]))
  assert.deepEqual(byKey.a.added, ['author', 'journal', 'volume', 'number', 'pages'])
  assert.equal(byKey.a.stillMissing, undefined)
  assert.match(byKey.wrong.status, /another title/)
  assert.match(byKey.gone.error, /DOI not found/)
  assert.equal(byKey.nodoi, undefined)
  assert.ok(overleaf.docs['refs.bib'].includes('year={2016}'))
  assert.ok(!overleaf.docs['refs.bib'].includes('2015'))
  assert.ok(overleaf.docs['refs.bib'].includes('journal = {Nature}'))
  const again = await call('complete_references', { project: 'P', keys: ['a', 'nodoi', 'zzz'] })
  assert.deepEqual(again.results.map(r => [r.key, r.status]), [['nodoi', 'has no DOI'], ['zzz', 'not found'], ['a', 'nothing to add']])
})

test('check_bibliography says so when there is nothing to check', async () => {
  const call = collectTools(s => registerReferenceTools(s, fakeOverleaf({ 'main.tex': 'Hi' })))
  assert.match(await call('check_bibliography', { project: 'P' }), /no \.bib file/)
})
