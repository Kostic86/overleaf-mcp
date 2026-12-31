import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readZip, ZipError } from '../src/zipRead.js'
import {
  Pandoc,
  countComments,
  countTrackedChanges,
  docxToLatex,
  graphicsPaths,
  openDocx,
  projectToDocx,
  resolveGraphics,
  summariseMessages,
} from '../src/pandoc.js'
import { docxKind, docxOptions, registerDocxTools } from '../src/docxTools.js'
import { makeSignedLink, verifyDownloadLink } from '../src/tools.js'
import { collectTools } from './helpers.mjs'

const sample = readFileSync(new URL('./fixtures/sample.docx', import.meta.url))
const twoPages = readFileSync(new URL('./fixtures/two-pages.pdf', import.meta.url))

/** A pandoc that answers from a function and records the requests. */
function fakePandoc(answer) {
  const requests = []
  return {
    requests,
    enabled: true,
    async convert(request) {
      requests.push(request)
      return answer(request)
    },
  }
}

test('readZip lists and unpacks the parts of a .docx', () => {
  const entries = readZip(sample)
  const doc = entries.find(e => e.name === 'word/document.xml')
  assert.ok(doc)
  assert.match(doc.read().toString('utf8'), /<w:document/)
  const image = entries.find(e => e.name.startsWith('word/media/'))
  assert.equal(image.read().subarray(1, 4).toString(), 'PNG')
})

test('readZip refuses what is not a ZIP and entries above the limit', () => {
  assert.throws(() => readZip(Buffer.from('hello world, this is not a zip file')), ZipError)
  const big = readZip(sample, { maxEntryBytes: 10 }).find(e => e.name === 'word/document.xml')
  assert.throws(() => big.read(), /too large/)
})

test('openDocx tells Word files from other files', () => {
  assert.throws(() => openDocx(Buffer.from('%PDF-1.4 not a docx at all, really')), /not a Word file/)
  assert.throws(() => openDocx(Buffer.alloc(0)), /not a Word file/)
  const entries = openDocx(sample)
  assert.equal(countComments(entries), 1)
  assert.equal(countTrackedChanges(entries), 2)
})

test('graphicsPaths reads \\graphicspath', () => {
  assert.deepEqual(graphicsPaths(['\\graphicspath{{figures/}{./img}}', '\\graphicspath{ {figures/} }']), ['figures/', 'img/'])
})

test('resolveGraphics finds images as LaTeX would and turns PDF figures into PNG names', () => {
  const texts = new Map([
    ['main.tex', '\\graphicspath{{figures/}}\n\\includegraphics[width=3cm]{plot}\n\\includegraphics{logo.png}\n\\includegraphics{gone}'],
    ['sec/a.tex', '\\newcommand{\\pic}[1]{\\includegraphics{#1}}\\includegraphics*{figures/photo}'],
  ])
  const available = new Set(['figures/plot.pdf', 'logo.png', 'figures/photo.JPG', 'main.tex'])
  const { texts: out, images, missing } = resolveGraphics(texts, available)
  assert.match(out.get('main.tex'), /\\includegraphics\[width=3cm\]\{figures\/plot\.pdf\.png\}/)
  assert.match(out.get('main.tex'), /\\includegraphics\{logo\.png\}/)
  assert.match(out.get('sec/a.tex'), /\\includegraphics\*\{figures\/photo\.JPG\}/)
  assert.match(out.get('sec/a.tex'), /\{#1\}/)
  assert.deepEqual([...images].sort(), ['figures/photo.JPG', 'figures/plot.pdf', 'logo.png'])
  assert.deepEqual(missing, ['gone'])
})

test('summariseMessages drops package notes and groups skipped commands', () => {
  const out = summariseMessages([
    { verbosity: 'INFO', message: 'Could not load include file graphicx.sty at line 2 column 22' },
    { verbosity: 'INFO', message: 'Loaded refs.bib from refs.bib' },
    { verbosity: 'INFO', message: "Skipped '\\maketitle' at line 5 column 27" },
    { verbosity: 'INFO', message: "Skipped '\\vspace{2pt}' at line 6 column 1" },
    { verbosity: 'INFO', message: "Skipped '\\vspace{1pt}' at line 9 column 1" },
    { verbosity: 'WARNING', message: 'Citeproc: citation nobody not found' },
  ])
  assert.deepEqual(out, { warnings: ['Citeproc: citation nobody not found'], skippedLatex: ['\\vspace (2x)', '\\maketitle'] })
})

test('docxToLatex moves images next to the .tex and writes a .bib for citations', async () => {
  const pandoc = fakePandoc(request =>
    request.to === 'bibtex'
      ? { output: '@book{k, title={T}}\n', messages: [] }
      : { output: 'Text \\citep{k}.\n\\includegraphics[keepaspectratio]{media/rId9.png}\n\\includegraphics{media/none.png}', messages: [] }
  )
  const result = await docxToLatex(pandoc, sample, { texPath: 'imports/paper.tex' })
  assert.equal(pandoc.requests[0].from, 'docx+citations')
  assert.equal(pandoc.requests[0]['track-changes'], 'accept')
  assert.deepEqual(pandoc.requests[0].variables, { bibliography: 'imports/paper' })
  assert.match(result.tex, /\\includegraphics\[keepaspectratio\]\{imports\/paper-media\/rId9\.png\}/)
  assert.deepEqual(result.media.map(m => m.path), ['imports/paper-media/rId9.png'])
  assert.equal(result.bib, '@book{k, title={T}}\n')
  assert.ok(result.notes.some(n => n.includes('media/none.png')))
  assert.ok(result.notes.some(n => n.includes('1 comment')))
})

test('docxToLatex asks for no .bib without citations', async () => {
  const pandoc = fakePandoc(() => ({ output: 'Plain text.', messages: [] }))
  const result = await docxToLatex(pandoc, sample, { texPath: 'paper.tex', bodyOnly: true })
  assert.equal(pandoc.requests.length, 1)
  assert.equal(pandoc.requests[0].standalone, false)
  assert.equal(result.bib, null)
})

function exportOverleaf(docs, files) {
  return {
    tree: () => [
      ...Object.keys(docs).map(path => ({ type: 'doc', path, id: path })),
      ...Object.keys(files).map(path => ({ type: 'file', path, id: path, hash: path })),
    ],
    rootDocPath: () => 'main.tex',
    getDocText: async (_, id) => docs[id],
    getFileBuffer: async (_, entry) => files[entry.path],
    readEntry: async (_, entry) => (entry.type === 'doc' ? Buffer.from(docs[entry.path]) : files[entry.path]),
  }
}

test('projectToDocx sends texts, bibliographies and images, with PDF figures as PNG', async () => {
  const docs = { 'main.tex': '\\input{sec/a}\\includegraphics{fig}\\bibliography{refs}', 'sec/a.tex': 'Hello' }
  const files = { 'refs.bib': Buffer.from('@book{k, title={T}}'), 'fig.pdf': twoPages, 'unused.zip': Buffer.from('x'), 'style.csl': Buffer.from('<style/>') }
  const pandoc = fakePandoc(() => ({ output: Buffer.from('DOCX').toString('base64'), base64: true, messages: [] }))
  const result = await projectToDocx(pandoc, exportOverleaf(docs, files), { _id: 'p1' }, { cslPath: 'style.csl' })
  const request = pandoc.requests[0]
  assert.equal(request.from, 'latex')
  assert.equal(request.to, 'docx')
  assert.equal(request.citeproc, true)
  assert.equal(request.csl, 'style.csl')
  assert.equal(request.text, '\\input{sec/a}\\includegraphics{fig.pdf.png}\\bibliography{refs}')
  assert.deepEqual(Object.keys(request.files).sort(), ['fig.pdf.png', 'main.tex', 'refs.bib', 'sec/a.tex', 'style.csl'])
  assert.equal(Buffer.from(request.files['fig.pdf.png'], 'base64').subarray(1, 4).toString(), 'PNG')
  assert.equal(result.buffer.toString(), 'DOCX')
  assert.equal(result.root, 'main.tex')
})

test('projectToDocx refuses a missing main file', async () => {
  const pandoc = fakePandoc(() => ({}))
  await assert.rejects(projectToDocx(pandoc, exportOverleaf({ 'a.tex': '' }, {}), { _id: 'p1' }, { rootPath: 'b.tex' }), /Main file not found/)
})

test('a .docx link is signed with its options', () => {
  const config = { publicUrl: 'https://tex.example.org', token: 'x'.repeat(32) }
  const params = { root: 'paper.tex', numbered: '1' }
  const link = new URL(makeSignedLink(config, 'a'.repeat(24), docxKind(params), 'b'.repeat(24), 'project.docx', params))
  assert.equal(link.pathname, `/mcp/download/${'a'.repeat(24)}/project.docx`)
  const query = Object.fromEntries(link.searchParams)
  assert.ok(verifyDownloadLink(config, 'a'.repeat(24), docxKind(query), query))
  assert.deepEqual(docxOptions(query), { rootPath: 'paper.tex', numberSections: true, cslPath: undefined, referenceDocPath: undefined })
  // Changing an option breaks the signature
  const changed = { ...query, root: 'other.tex' }
  assert.ok(!verifyDownloadLink(config, 'a'.repeat(24), docxKind(changed), changed))
})

function importOverleaf(entries) {
  const written = {}
  return {
    written,
    userId: 'u1',
    getProject: async () => ({ _id: 'p1' }),
    findEntry: (_, path) => entries.find(e => e.path === path) || null,
    getFileBuffer: async () => sample,
    putContents: async (_, path, body) => { written[path] = body },
    replaceDocText: async (_, id, content) => { written[id] = content },
  }
}

test('the Word tools say what is missing when pandoc is not set up', async () => {
  const call = collectTools(server => registerDocxTools(server, importOverleaf([]), { config: {}, pandoc: new Pandoc(null) }))
  await assert.rejects(call('read_docx', { project: 'p', path: 'a.docx' }), /PANDOC_URL/)
})

test('import_docx writes .tex and images and refuses to overwrite unless asked', async () => {
  const pandoc = fakePandoc(() => ({ output: '\\includegraphics{media/rId9.png}', messages: [] }))
  const entries = [{ type: 'file', path: 'David.docx', id: 'f1', hash: 'h' }]
  const overleaf = importOverleaf(entries)
  const call = collectTools(server => registerDocxTools(server, overleaf, { config: {}, pandoc }))
  const result = await call('import_docx', { project: 'p', path: 'David.docx' })
  assert.deepEqual(result.written, ['David.tex', 'David-media/ (1 images)'])
  assert.equal(overleaf.written['David.tex'].toString(), '\\includegraphics{David-media/rId9.png}')
  assert.ok(overleaf.written['David-media/rId9.png'])

  entries.push({ type: 'doc', path: 'David.tex', id: 'd1' })
  await assert.rejects(call('import_docx', { project: 'p', path: 'David.docx' }), /overwrite: true/)
  await call('import_docx', { project: 'p', path: 'David.docx', overwrite: true })
  assert.equal(overleaf.written.d1, '\\includegraphics{David-media/rId9.png}')
  await assert.rejects(call('import_docx', { project: 'p', path: 'David.tex' }), /not a Word file/)
})

test('read_docx reports changes and comments', async () => {
  const pandoc = fakePandoc(() => ({ output: 'We study [very ]{.insertion author="David"}cats.', messages: [] }))
  const call = collectTools(server =>
    registerDocxTools(server, importOverleaf([{ type: 'file', path: 'a.docx', id: 'f', hash: 'h' }]), { config: {}, pandoc })
  )
  const out = await call('read_docx', { project: 'p', path: 'a.docx' })
  assert.match(out, /^2 tracked change\(s\), 1 comment\(s\)/)
  assert.match(out, /\.insertion/)
  assert.equal(pandoc.requests[0].to, 'markdown')
  assert.equal(pandoc.requests[0]['track-changes'], 'all')
})

// With a real pandoc server: PANDOC_URL=http://127.0.0.1:3030 npm test
test('round trip through a real pandoc', { skip: !process.env.PANDOC_URL }, async () => {
  const pandoc = new Pandoc(process.env.PANDOC_URL)
  const docs = { 'main.tex': '\\documentclass{article}\\begin{document}\\section{Intro}Hello $x^2$ \\cite{k}.\\input{b}\\includegraphics{fig}\\bibliography{refs}\\end{document}', 'b.tex': 'Second part.' }
  const files = { 'refs.bib': Buffer.from('@book{k, author={Ann Author}, title={Title}, year={2020}, publisher={P}}'), 'fig.pdf': twoPages }
  const { buffer } = await projectToDocx(pandoc, exportOverleaf(docs, files), { _id: 'p1' })
  const back = await docxToLatex(pandoc, buffer, { texPath: 'back.tex', bodyOnly: true })
  assert.match(back.tex, /\\section\{Intro\}/)
  assert.match(back.tex, /Second part\./)
  assert.match(back.tex, /Author/)
  assert.equal(back.media.length, 1)
  const read = await (await import('../src/pandoc.js')).readDocxText(pandoc, sample, {})
  assert.match(read.text, /\{\.insertion author="David"/)
  assert.match(read.text, /\{\.comment-start id="1" author="David"/)
})

test('an abstract in the preamble moves into the document', async () => {
  const { abstractIntoDocument } = await import('../src/pandoc.js')
  assert.equal(
    abstractIntoDocument('\\title{T}\n\\begin{abstract}Short.\\end{abstract}\n\\begin{document}\n\\maketitle\nText\\end{document}'),
    '\\title{T}\n\n\\begin{document}\n\\begin{abstract}Short.\\end{abstract}\n\n\\maketitle\nText\\end{document}'
  )
  const inside = '\\begin{document}\\begin{abstract}A\\end{abstract}\\end{document}'
  assert.equal(abstractIntoDocument(inside), inside)
})

test('read_docx and import_docx take a .docx sent with an upload link', async () => {
  const { WordFileStore } = await import('../src/wordFiles.js')
  const wordFiles = new WordFileStore()
  await wordFiles.set('p1', 'David.docx', sample, 'u1')
  const pandoc = fakePandoc(() => ({ output: 'Text', messages: [] }))
  const overleaf = importOverleaf([])
  const call = collectTools(server => registerDocxTools(server, overleaf, { config: {}, pandoc, wordFiles }))
  assert.match(await call('read_docx', { project: 'p', path: 'David.docx' }), /Text$/)
  assert.deepEqual((await call('import_docx', { project: 'p', path: './David.docx' })).written, ['David.tex'])
  await assert.rejects(call('read_docx', { project: 'p', path: 'Other.docx' }), /create_upload_link/)
})

test('unnumberHeadings drops numbers only when all headings have them', async () => {
  const { unnumberHeadings } = await import('../src/pandoc.js')
  assert.equal(unnumberHeadings('\\section{1 Intro}\\subsection{1.2. Part}'), '\\section{Intro}\\subsection{Part}')
  assert.equal(unnumberHeadings('\\section{1 Intro}\\section{Method}'), '\\section{1 Intro}\\section{Method}')
  assert.equal(unnumberHeadings('\\section{2020 was a year}'), '\\section{2020 was a year}')
})

test('docxToLatex leaves out \\bibliography without citations', async () => {
  const pandoc = fakePandoc(() => ({ output: '\\begin{document}\nText\n\\bibliography{paper}\n\\end{document}', messages: [] }))
  const result = await docxToLatex(pandoc, sample, { texPath: 'paper.tex' })
  assert.equal(result.tex, '\\begin{document}\nText\n\\end{document}')
})
