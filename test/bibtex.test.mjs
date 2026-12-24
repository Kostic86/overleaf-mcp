import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BibtexError,
  fetchBibtex,
  formatEntry,
  normaliseDoi,
  parseEntry,
  scanBib,
  suggestKey,
  uniqueKey,
} from '../src/bibtex.js'

// As Crossref answers doi.org content negotiation: one line, leading space
const CROSSREF =
  ' @article{LeCun_2015, title={Deep learning}, volume={521}, ISSN={1476-4687}, url={http://dx.doi.org/10.1038/nature14539}, DOI={10.1038/nature14539}, number={7553}, journal={Nature}, publisher={Springer Science and Business Media LLC}, author={LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey}, year={2015}, month=may, pages={436–444} }'

test('normaliseDoi accepts links and prefixes', () => {
  assert.equal(normaliseDoi('https://doi.org/10.1038/nature14539'), '10.1038/nature14539')
  assert.equal(normaliseDoi('doi: 10.48550/arXiv.1706.03762'), '10.48550/arXiv.1706.03762')
  assert.throws(() => normaliseDoi('nature14539'), BibtexError)
})

test('parses and reformats a Crossref entry', () => {
  const entry = parseEntry(CROSSREF.trim())
  assert.equal(entry.type, 'article')
  assert.equal(entry.key, 'LeCun_2015')
  assert.deepEqual(entry.fields.find(([n]) => n === 'month'), ['month', 'may'])
  assert.deepEqual(entry.fields.find(([n]) => n === 'doi'), ['doi', '{10.1038/nature14539}'])
  assert.equal(entry.fields.length, 12)
  entry.key = suggestKey(entry)
  assert.equal(entry.key, 'lecun2015')
  const out = formatEntry(entry)
  assert.ok(out.startsWith('@article{lecun2015,\n  title = {Deep learning},\n'))
  assert.ok(out.endsWith('  pages = {436–444}\n}'))
})

test('nested braces and quoted values', () => {
  const entry = parseEntry('@book{k, title = {The {LaTeX} Companion}, note = "a, b", year = 2004}')
  assert.deepEqual(entry.fields, [
    ['title', '{The {LaTeX} Companion}'],
    ['note', '"a, b"'],
    ['year', '2004'],
  ])
})

test('suggestKey handles accents, braces and missing authors', () => {
  assert.equal(suggestKey(parseEntry('@article{x, author={M{\\"u}ller, J{\\"o}rg}, year={2021}}')), 'muller2021')
  assert.equal(suggestKey(parseEntry('@article{x, author={Ada Lovelace}, year={1843}}')), 'lovelace1843')
  assert.equal(suggestKey(parseEntry('@misc{x, title={T}}')), 'ref')
})

test('scanBib finds keys and DOIs, uniqueKey avoids clashes', () => {
  const bib = '@article{a2020,\n doi = {10.1/ABC}\n}\n@string{x = "y"}\n@book{b2021, title={T}}\n'
  const { keys, dois } = scanBib(bib)
  assert.deepEqual([...keys], ['a2020', 'b2021'])
  assert.equal(dois.get('10.1/abc'), 'a2020')
  assert.equal(dois.size, 1)
  assert.equal(uniqueKey('a2020', keys), 'a2020a')
  assert.equal(uniqueKey('c2020', keys), 'c2020')
})

test('fetchBibtex uses content negotiation and reports errors', async () => {
  let seen
  const ok = async (url, init) => {
    seen = { url, accept: init.headers.Accept }
    return new Response(CROSSREF, { status: 200 })
  }
  assert.equal(await fetchBibtex('10.1038/nature14539', { fetchFn: ok }), CROSSREF.trim())
  assert.equal(seen.url, 'https://doi.org/10.1038/nature14539')
  assert.match(seen.accept, /application\/x-bibtex/)
  await assert.rejects(fetchBibtex('10.1/none', { fetchFn: async () => new Response('', { status: 404 }) }), /DOI not found/)
  await assert.rejects(fetchBibtex('10.1/x', { fetchFn: async () => new Response('<html>', { status: 200 }) }), /No BibTeX/)
})

// As DataCite answers doi.org content negotiation for an arXiv DOI
const DATACITE = `@misc{https://doi.org/10.48550/arxiv.1706.03762,
  doi = {10.48550/ARXIV.1706.03762},
  url = {https://arxiv.org/abs/1706.03762},
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob and Jones, Llion and Gomez, Aidan N. and Kaiser, Lukasz and Polosukhin, Illia},
  keywords = {Computation and Language (cs.CL), Machine Learning (cs.LG), FOS: Computer and information sciences, FOS: Computer and information sciences},
  title = {Attention Is All You Need},
  publisher = {arXiv},
  year = {2017},
  copyright = {arXiv.org perpetual, non-exclusive license}
}`

test('arXiv: identifiers and links become DataCite DOIs', () => {
  assert.equal(normaliseDoi('arXiv:1706.03762'), '10.48550/arXiv.1706.03762')
  assert.equal(normaliseDoi('arxiv:1706.03762v7'), '10.48550/arXiv.1706.03762')
  assert.equal(normaliseDoi('https://arxiv.org/abs/2101.00001v2'), '10.48550/arXiv.2101.00001')
  assert.equal(normaliseDoi('https://arxiv.org/pdf/2101.00001.pdf'), '10.48550/arXiv.2101.00001')
  assert.equal(normaliseDoi('arXiv:hep-th/9901001'), '10.48550/arXiv.hep-th/9901001')
  assert.equal(normaliseDoi('https://doi.org/10.48550/arXiv.1706.03762'), '10.48550/arXiv.1706.03762')
  assert.throws(() => normaliseDoi('arXiv:not-an-id'), BibtexError)
})

test('a DataCite entry for an arXiv paper is read, keyed and found again', async () => {
  const fetchFn = async url => {
    assert.equal(url, 'https://doi.org/10.48550/arXiv.1706.03762')
    return new Response(DATACITE, { status: 200 })
  }
  const entry = parseEntry(await fetchBibtex(normaliseDoi('arXiv:1706.03762'), { fetchFn }))
  assert.equal(entry.type, 'misc')
  assert.equal(entry.key, 'https://doi.org/10.48550/arxiv.1706.03762')
  assert.equal(entry.fields.find(([n]) => n === 'title')[1], '{Attention Is All You Need}')
  assert.equal(entry.fields.length, 8)
  entry.key = suggestKey(entry)
  assert.equal(entry.key, 'vaswani2017')
  // The registry writes the DOI in capitals; the same DOI is not added twice
  const { dois } = scanBib(formatEntry(entry))
  assert.equal(dois.get('10.48550/arxiv.1706.03762'), 'vaswani2017')
})

test('fetchBibtex waits and tries again when asked too fast', async () => {
  const answers = [new Response('', { status: 429 }), new Response('@misc{a, title={T}}')]
  assert.match(await fetchBibtex('10.1/x', { fetchFn: async () => answers.shift(), pauseMs: 1 }), /^@misc/)
  await assert.rejects(fetchBibtex('10.1/x', { fetchFn: async () => new Response('', { status: 429 }), pauseMs: 1 }), /answered 429/)
})
