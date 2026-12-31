import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkSubmission, countWords } from '../src/submissionCheck.js'
import { getVenue, listVenues, loadVenues, resetVenues, venueCaveats } from '../src/venues.js'
import { registerSubmissionTools } from '../src/submissionTools.js'
import { collectTools, fakeOverleaf } from './helpers.mjs'

const R = String.raw
const WORDS = { textWords: 900, headWords: 20, outside: 30 }

function check(main, { venue = null, files = {}, words = WORDS, people = [], options = {}, paths = [] } = {}) {
  const all = [{ path: 'main.tex', text: main }, ...Object.entries(files).map(([path, text]) => ({ path, text }))]
  return checkSubmission({ files: all, paths: [...all.map(f => f.path), ...paths], mainPath: 'main.tex', venue: venue && getVenue(venue), words, people, options })
}
const checks = r => [...r.problems.map(p => `P:${p.check}`), ...r.warnings.map(w => `W:${w.check}`)]
const find = (list, re) => list.find(x => re.test(x.message))

test('every shipped profile loads and has the fields others rely on', () => {
  const venues = loadVenues()
  assert.ok(venues.size >= 3)
  for (const v of venues.values()) {
    assert.ok(v.id && v.name && v.series && v.year && /^\d{4}-\d{2}-\d{2}$/.test(v.checked), v.id)
    assert.ok(v.sources.length && v.sources.every(s => /^https:\/\//.test(s.url)), v.id)
    for (const key of ['format', 'length', 'anonymity', 'accessibility', 'review', 'writing', 'checks']) assert.ok(v[key], `${v.id}: ${key}`)
    assert.ok(Array.isArray(v.review.criteria) && v.review.criteria.every(c => c.name && c.question), v.id)
    assert.ok(Array.isArray(v.writing.structure) && v.writing.basis, v.id)
    assert.ok(['required', 'recommended', 'none'].includes(v.accessibility.altText), v.id)
  }
})

test('profiles by id, by series and year; unknown ones are refused', () => {
  assert.equal(getVenue('chi-2027-papers').series, 'CHI')
  assert.equal(getVenue('CHI').id, 'chi-2027-papers')
  assert.equal(getVenue("CSCW '27").id, 'cscw-2027')
  assert.equal(getVenue('icrs 2027').id, 'icrs-2027')
  assert.throws(() => getVenue('UIST'), /No conference profile "UIST". Known: .*chi-2027-papers/)
  assert.ok(listVenues().every(v => v.id && v.name && v.checked))
  assert.deepEqual(venueCaveats({ checked: '2026-12-31' }, new Date('2027-01-31')), [])
  assert.match(venueCaveats({ checked: '2026-01-01', unconfirmed: ['writing'] }, new Date('2027-01-31')).join(' '), /Last checked 2026-01-01.*writing/)
})

test('VENUES_DIR adds profiles and replaces shipped ones with the same id', () => {
  const dir = mkdtempSync(join(tmpdir(), 'venues-'))
  writeFileSync(join(dir, 'chi.json'), JSON.stringify({ id: 'chi-2027-papers', name: 'Mine', series: 'CHI', year: 2027, checked: '2027-01-01' }))
  writeFileSync(join(dir, 'broken.json'), '{')
  const venues = loadVenues({ dirs: [new URL('../src/venues/', import.meta.url).pathname, dir] })
  assert.equal(venues.get('chi-2027-papers').name, 'Mine')
  assert.ok(venues.has('icrs-2027'))
})

test('a clean CHI submission passes', () => {
  const r = check(R`\documentclass[manuscript,review,anonymous]{acmart}
\author{Jane Doe}
\begin{document}
\begin{abstract}Short.\end{abstract}
Text as described by Doe et al.
\begin{figure}\includegraphics{a}\Description{A bar chart}\caption{Bars}\end{figure}
\begin{acks}Thanks to the Example Foundation.\end{acks}
\end{document}`, { venue: 'CHI', words: { textWords: 6000, headWords: 50, outside: 400 }, paths: ['a.png'] })
  assert.deepEqual(checks(r), [])
  assert.deepEqual(r.passed, ['format', 'length', 'anonymity', 'open-items', 'references', 'alt-text'])
  assert.equal(r.words, 6050)
})

test('format and anonymity: class options, visible authors, metadata, links, self-citations, acks', () => {
  const r = check(R`\documentclass[sigconf]{acmart}
\hypersetup{pdfauthor={Jane Doe}}
\author{Jane Doe}
\begin{document}
In our previous work [3] we found it. Doe built it. Write to jane@uni.example.org.
Code: \url{https://github.com/janedoe/tool}, data: \url{https://anonymous.4open.science/r/x}.
\section*{Acknowledgments} DFG grant 123.
\end{document}`, { venue: 'chi-2027-papers', people: [{ first_name: 'Jane', last_name: 'Doe' }] })
  assert.match(find(r.problems, /options missing/).message, /manuscript, review/)
  assert.ok(find(r.problems, /anonymous is missing/))
  assert.ok(find(r.problems, /\\author shows a name: Jane Doe/))
  assert.ok(find(r.problems, /pdfauthor/))
  assert.deepEqual(find(r.warnings, /Names of people/).at, ['main.tex:5: Doe'])
  assert.deepEqual(find(r.warnings, /first person/).at, ['main.tex:5: In our previous'])
  assert.deepEqual(find(r.warnings, /E-mail/).at, ['main.tex:5: jane@uni.example.org'])
  assert.deepEqual(find(r.warnings, /Links/).at, ['main.tex:6: https://github.com/janedoe/tool'])
  assert.ok(find(r.warnings, /Acknowledgments are visible/))
})

test('eusset: hidden arguments, acks stay visible, alt text required, \\cite, AI statement', () => {
  const main = R`\documentclass[noneusset,anonymous]{eusset}
\newcommand{\blind}[2]{#1}
\author{Volker Wulf}
\begin{document}
Prior work \blind{(withheld)}{by Wulf \citep{w}}. \anon[ANON]{Siegen} \cite{w}
\begin{figure}\includegraphics[width=3cm]{a}\caption{Map}\end{figure}
\begin{figure}\includegraphics[alt={A map}]{b}\end{figure}
\begin{acks}Thanks.\end{acks}
\end{document}`
  const r = check(main, { venue: 'ICRS', people: [{ first_name: 'Volker', last_name: 'Wulf' }], files: { 'r.bib': '@misc{w, title={T}, author={A}, year={2020}}' } })
  assert.equal(find(r.problems, /text alternative/).message, '1 of 2 image(s) without a text alternative; add alt={...} to \\includegraphics')
  assert.ok(find(r.problems, /AI tools/))
  assert.deepEqual(find(r.warnings, /\\cite is used/).at, ['main.tex:5'])
  assert.match(find(r.warnings, /Acknowledgments/).message, /anonsuppress/)
  assert.equal(find(r.warnings, /Names of people/), undefined)
  const withAi = check(main.replace('Prior work', 'We used ChatGPT to edit the text. Prior work'), { venue: 'ICRS' })
  assert.ok(withAi.passed.includes('ai-statement'))
  assert.ok(withAi.passed.includes('format') === false)
})

test('length: limits, recommended range, captions, abstract, appendix', () => {
  const doc = words => R`\documentclass[noneusset,anonymous]{eusset}
\begin{abstract}${'word '.repeat(words)}\end{abstract}
\begin{document}We used no AI tools.\end{document}`
  const over = check(doc(201), { venue: 'ICRS', words: { textWords: 990, headWords: 20, outside: 30 } })
  assert.deepEqual(over.problems.map(p => p.message), ['1040 words; the limit is 1000', 'The abstract has about 201 words; at most 200 are allowed'])
  const under = check(doc(10), { venue: 'ICRS', words: { textWords: 700, headWords: 10, outside: 0 } })
  assert.deepEqual(under.problems.map(p => p.message), ['710 words; at least 800 are asked for'])
  const chi = R`\documentclass[manuscript,review,anonymous]{acmart}\begin{document}x\appendix y\end{document}`
  const long = check(chi, { venue: 'CHI', words: { textWords: 12500, headWords: 100, outside: 900 } })
  assert.match(long.problems[0].message, /^12600 words without captions; above 12000/)
  assert.ok(find(long.warnings, /includes the appendix/))
  assert.match(check(chi, { venue: 'CHI', words: { textWords: 9000, headWords: 0, outside: 0 } }).warnings[0].message, /5000–8000 are recommended/)
  assert.deepEqual(check(chi, { words: { textWords: 600, headWords: 0, outside: 0 }, options: { maxWords: 500 } }).problems.map(p => p.message), ['600 words; the limit is 500'])
  assert.ok(check(chi, { words: { error: 'CLSI down' } }).notChecked.includes('length: the word count failed (CLSI down)'))
  assert.equal(countWords(R`We \emph{study} $x^2$ in \cite{a}, 2,300 times.`), 7)
})

test('open items: commands, markers, own image command with a missing file', () => {
  const r = check(R`\documentclass{article}
\newcommand{\todo}[1]{\textcolor{red}{[TO DO: #1]}}
\newcommand{\image}[2]{\IfFileExists{#2}{\includegraphics[width=#1]{#2}}{\fbox{missing}}}
\begin{document}
\todo{add numbers} TODO: cite. Result is ?? and \placeholder{Method}. % TODO in a comment
\image{3cm}{fig/map} \image{3cm}{fig/there}
\end{document}`, { paths: ['fig/there.png'] })
  assert.deepEqual(find(r.problems, /open item/).at, [
    'main.tex:5: \\todo{add numbers}',
    'main.tex:5: \\placeholder{Method}',
    'main.tex:5: TODO: cite. Result is ?? and \\placeholder{Method}.',
    'main.tex:5: ?? and \\placeholder{Method}.',
    'main.tex:6: \\image: fig/map is missing',
  ])
  // Without a venue alt texts are a recommendation; \image has no alt
  assert.match(find(r.warnings, /text alternative/).message, /^2 of 2 image/)
})

test('references: citations, bib files, labels and incomplete entries come from the other checks', () => {
  const r = checkSubmission({
    files: [{ path: 'main.tex', text: 'x' }],
    bib: { undefinedCitations: [{ key: 'smith', usedAt: ['main.tex:3'], similar: ['smith20'] }], missingBibFiles: [{ file: 'refs.bib', at: 'main.tex:9' }], incomplete: [{ key: 'a', missing: ['year'], at: 'r.bib:1' }] },
    lint: [{ rule: 'undefined-reference', severity: 'error', file: 'main.tex', line: 4, detail: 'fig:x' }, { rule: 'unclosed-environment', severity: 'error', file: 'main.tex', line: 5 }, { rule: 'ellipsis', severity: 'style', file: 'main.tex', line: 1 }],
  })
  assert.deepEqual(r.problems.map(p => [p.check, p.at]), [
    ['references', ['main.tex:3: smith (similar: smith20)']],
    ['references', ['main.tex:9: refs.bib']],
    ['references', ['main.tex:4: fig:x']],
    ['latex', ['main.tex:5: unclosed-environment']],
  ])
  assert.deepEqual(r.warnings.map(w => w.at), [['r.bib:1: a (year)']])
})

test('venue_profile and check_submission tools', async () => {
  resetVenues()
  const overleaf = {
    ...fakeOverleaf({ 'main.tex': R`\documentclass[manuscript,review]{acmart}\author{Ann Lee}\begin{document}\todo{x}\cite{k}\end{document}`, 'refs.bib': '@misc{k, title={T}, author={A}, year={2020}}' }),
    getProject: async () => ({ _id: 'p1', name: 'P', owner_ref: 'u1', collaberator_refs: ['u2'] }),
    wordCount: async () => ({ textWords: 6000, headWords: 10, outside: 5 }),
    getUsersById: async ids => new Map(ids.map(id => [id, { first_name: 'Ann', last_name: id === 'u1' ? 'Lee' : 'Ray' }])),
  }
  const call = collectTools(s => registerSubmissionTools(s, overleaf))
  assert.ok((await call('venue_profile', {})).venues.some(v => v.id === 'cscw-2027'))
  const profile = await call('venue_profile', { venue: 'CSCW' })
  assert.equal(profile.id, 'cscw-2027')
  assert.ok(profile.caveats.some(c => /Not confirmed/.test(c)))
  const r = await call('check_submission', { project: 'P', venue: 'CHI' })
  assert.equal(r.venue.id, 'chi-2027-papers')
  assert.equal(r.words, 6010)
  assert.deepEqual(r.problems.map(p => p.check), ['anonymity', 'anonymity', 'open-items'])
  const generic = await call('check_submission', { project: 'P' })
  assert.match(generic.venue, /^none/)
  assert.ok(!generic.problems.some(p => p.check === 'anonymity'))
  await assert.rejects(call('check_submission', { project: 'P', venue: 'nope' }), /No conference profile/)
})
