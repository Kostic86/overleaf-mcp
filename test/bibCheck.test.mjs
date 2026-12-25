import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkBibliography, fieldsToAdd, insertFields, missingFields, parseBib, sameWork, scanLatex } from '../src/bibCheck.js'
import { maskLatex } from '../src/latexText.js'
import { parseEntry } from '../src/bibtex.js'

test('maskLatex keeps positions and hides comments, verbatim and \\iffalse', () => {
  const text = 'a \\% b % c\n\\verb|%x| d\n\\begin{lstlisting}\n\\cite{no}\n\\end{lstlisting}\n\\iffalse \\ifx a\\fi \\cite{no}\\fi e $\\iff$\n\\end{document} \\cite{no}'
  const masked = maskLatex(text)
  assert.equal(masked.length, text.length)
  assert.equal(masked.split('\n').length, text.split('\n').length)
  assert.ok(!masked.includes('no'))
  assert.ok(masked.includes('a \\% b'))
  assert.ok(!masked.includes('% c'))
  assert.equal(masked.indexOf(' d\n'), text.indexOf(' d\n'))
  assert.ok(masked.includes('e $\\iff$'))
})

test('scanLatex reads the usual citation commands', () => {
  const s = scanLatex(String.raw`\cite{a,b} \citep[see][p.~5]{c} \parencite*{d} \Textcite{e}
\parencites(pre)(post)[1]{f}[2]{g} \volcite{2}[5]{h} \citetext{not a key} \nocite{i}
\newcommand{\mycite}[1]{\cite{#1}} \mycite{j} \renewcommand{\cite}[1]{x} \setcitestyle{round}
% \cite{commented}
\cite{ k ,
  l }`)
  assert.deepEqual(s.citations.map(c => c.key), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'])
  assert.equal(s.citations.at(-1).line, 6)
  assert.equal(s.citesAll, false)
  assert.equal(scanLatex('\\nocite{*}').citesAll, true)
})

test('parseBib handles braces, quotes, macros and broken entries', () => {
  const { entries, problems } = parseBib(`@string{j = "Journal"}
@article{a,
  title = {A {B} "c"},
  author = "M{\\"u}ller, X.",
  journal = j # " of X",
  year = 2020,
}
@comment{ @article{hidden, title={x}} }
@book(b, title = {T})
@article{nocomma,
  title = {A}
  year = 2001
}
@article{open,
  title = {never closed,
  year = 2002
}
@misc{after, title = {fine}}`)
  assert.deepEqual(entries.map(e => e.key), ['a', 'b', 'nocomma', 'open', 'after'])
  const a = entries[0]
  assert.equal(a.line, 2)
  assert.equal(a.fields.get('title').value, 'A {B} "c"')
  assert.equal(a.fields.get('author').value, 'M{\\"u}ller, X.')
  assert.equal(a.fields.get('journal').value, 'j of X')
  assert.equal(a.fields.get('year').value, '2020')
  assert.equal(entries[2].fields.get('year').value, '2001')
  assert.deepEqual(problems.map(p => p.key), ['nocomma', 'open'])
  assert.match(problems[0].problem, /comma is missing after title/)
  assert.match(problems[1].problem, /not closed/)
})

test('missingFields knows alternatives, inheritance and biblatex', () => {
  const entries = parseBib(`@article{x, author={A}, title={T}, journaltitle={J}, date={2020-01}}
@inproceedings{y, author={A}, title={T}, year=2020, crossref={proc}}
@proceedings{proc, title={Proc}, year=2020}
@book{z, editor={E}, title={T}, year={}}`).entries
  const find = key => entries.find(e => e.key === key)
  assert.deepEqual(missingFields(entries[0]), [])
  assert.deepEqual(missingFields(entries[1], { find }), [])
  assert.deepEqual(missingFields(entries[1]), ['booktitle'])
  assert.deepEqual(missingFields(entries[3]), ['year or date', 'publisher'])
  assert.deepEqual(missingFields(entries[3], { biblatex: true }), ['year or date'])
})

const main = String.raw`\documentclass{article}
\begin{document}
\cite{smith2020} \cite{Doe2019} \cite{smth2021} \cite{old}
\input{chapters/one}
\bibliographystyle{plain}
\bibliography{refs,lost}
\end{document}`

test('checkBibliography reports each kind of problem with its place', () => {
  const r = checkBibliography(
    [
      { path: 'main.tex', text: main },
      { path: 'chapters/one.tex', text: 'x\n\\citet{child}' },
      {
        path: 'refs.bib',
        text: `@article{smith2020, author={S}, title={The same long title}, journal={J}, year=2020, doi={10.1000/ABC}}
@article{smith2020, author={S}, title={T}, journal={J}, year=2020}
@article{doe2019, author={D}, title={The same long title}, journal={J}, year=2020, doi={https://doi.org/10.1000/abc}}
@article{smith2021, author={S}, title={Unused}, doi={10.1/x}}
@inproceedings{child, author={C}, title={C}, year=2000, crossref={parent}}
@proceedings{parent, title={P}, year=2000}
@artcle{typo, title={x}}`,
      },
      { path: 'archive.bib', text: '@misc{old, title={x}}' },
    ],
    { mainPath: 'main.tex' }
  )
  assert.equal(r.system, 'bibtex')
  assert.deepEqual(r.bibFiles, ['refs.bib'])
  assert.deepEqual(r.notLoadedBibFiles, ['archive.bib'])
  assert.deepEqual(r.missingBibFiles, [{ file: 'lost.bib', at: 'main.tex:6' }])
  const undefinedKeys = Object.fromEntries(r.undefinedCitations.map(u => [u.key, u]))
  assert.deepEqual(Object.keys(undefinedKeys), ['Doe2019', 'smth2021', 'old'])
  assert.deepEqual(undefinedKeys.Doe2019.similar, ['doe2019'])
  assert.deepEqual(undefinedKeys.smth2021.similar.slice().sort(), ['smith2020', 'smith2021'])
  assert.deepEqual(undefinedKeys.smth2021.usedAt, ['main.tex:3'])
  assert.match(undefinedKeys.old.hint, /archive\.bib/)
  assert.deepEqual(r.unused.map(u => u.key), ['doe2019', 'smith2021', 'typo'])
  assert.deepEqual(r.duplicateKeys, [{ key: 'smith2020', at: ['refs.bib:1', 'refs.bib:2'] }])
  assert.deepEqual(r.possibleDuplicates, [{ reason: 'same DOI', keys: ['smith2020', 'doe2019'], at: ['refs.bib:1', 'refs.bib:3'] }])
  assert.deepEqual(r.incomplete.map(i => [i.key, i.missing]), [['smith2021', ['journal or journaltitle', 'year or date']]])
  assert.deepEqual(r.unknownTypes.map(u => u.type), ['artcle'])
})

test('\\bibitem, embedded .bib files, \\nocite{*} and paths next to the main file', () => {
  const items = checkBibliography([{ path: 'm.tex', text: '\\cite{a}\n\\begin{thebibliography}{9}\n\\bibitem[A]{a} x\n\\bibitem{b} y\n\\end{thebibliography}' }])
  assert.deepEqual(items.undefinedCitations, [])
  assert.deepEqual(items.unused, [{ key: 'b', at: 'm.tex:4' }])

  const embedded = checkBibliography([
    { path: 'm.tex', text: '\\begin{filecontents*}[overwrite]{own.bib}\n@misc{q, title={x}}\n@misc{r, note={}}\n\\end{filecontents*}\n\\usepackage{biblatex}\\addbibresource{own.bib}\n\\cite{q}' },
  ])
  assert.equal(embedded.system, 'biblatex')
  assert.deepEqual(embedded.unused, [{ key: 'r', at: 'm.tex:3' }])
  assert.equal(embedded.incomplete[0].at, 'm.tex:3')

  const nested = checkBibliography(
    [
      { path: 'paper/main.tex', text: '\\bibliography{../lib/refs}\\nocite{*}' },
      { path: 'lib/refs.bib', text: '@misc{q, title={x}}' },
    ],
    { mainPath: 'paper/main.tex' }
  )
  assert.deepEqual(nested.missingBibFiles, [])
  assert.deepEqual(nested.unused, [])
})

test('fieldsToAdd and insertFields only add what is missing', () => {
  const text = `@article{a,
    title = {Deep learning},
    doi = {10.1038/nature14539},
}

@article{b, title={Other}}
@article{c}`
  const { entries } = parseBib(text)
  const record = parseEntry('@article{LeCun_2015, title={Deep learning}, volume={521}, ISSN={1}, number={7553}, journal={Nature}, publisher={Springer}, author={LeCun, Yann}, year={2015}, month=may, pages={436–444} }')
  const fields = fieldsToAdd(entries[0], record)
  assert.deepEqual(fields.map(([n]) => n), ['author', 'journal', 'year', 'volume', 'number', 'pages'])
  const out = insertFields(text, [{ entry: entries[0], fields }, { entry: entries[1], fields: [['year', '{2001}']] }, { entry: entries[2], fields: [['title', '{C}']] }])
  const again = parseBib(out)
  assert.deepEqual(again.problems, [])
  assert.equal(again.entries[0].fields.get('journal').value, 'Nature')
  assert.equal(again.entries[0].fields.get('title').value, 'Deep learning')
  assert.equal(again.entries[1].fields.get('year').value, '2001')
  assert.equal(again.entries[2].fields.get('title').value, 'C')
  assert.ok(out.includes('\n    journal = {Nature},\n    year'))
})

test('sameWork spots a wrong DOI', () => {
  assert.equal(sameWork('{Deep Learning}', 'Deep learning'), true)
  assert.equal(sameWork('Attention is all you need', 'Attention Is All You Need [preprint]'), true)
  assert.equal(sameWork('Attention is all you need', 'Growth of wheat in Bavaria'), false)
  assert.equal(sameWork('', 'x'), null)
})

const citedKeys = (text, extra = []) => {
  const files = [{ path: 'main.tex', text }, ...extra]
  return checkBibliography([...files, { path: 'r.bib', text: '@misc{nothing, title={x}}' }]).undefinedCitations.map(c => `${c.key}@${c.usedAt[0]}`)
}

test('own citation commands are recognised by their definition', () => {
  assert.deepEqual(citedKeys(String.raw`\newcommand{\quelle}[1]{(vgl.~\cite{#1})}
\newcommand\seite[2]{\cite[S.~#1]{#2}}
\newcommand{\opt}[2][siehe]{\parencite[#1]{#2}}
\def\kurz#1#2{\footnote{#1: \cite{#2}}}
\let\zit\cite
\newcommand{\alias}{\textcite}
\NewDocumentCommand{\neu}{s O{} m m}{\cite[#2]{#4}}
\newcommand{\buch}[1]{\cite{book:#1}}
\newcommand{\zwei}[2]{\cite{#1,#2}}
\quelle{a,b} \seite{5}{c} \opt{d} \opt[cf.]{e} \kurz{Text}{f} \zit[S.~1]{g} \alias{h} \neu*[x]{no}{i}
\buch{j} \zwei{k}{l}`), ['a@main.tex:10', 'b@main.tex:10', 'c@main.tex:10', 'd@main.tex:10', 'e@main.tex:10', 'f@main.tex:10', 'g@main.tex:10', 'h@main.tex:10', 'i@main.tex:10', 'book:j@main.tex:11', 'k@main.tex:11', 'l@main.tex:11'])
})

test('definitions build on each other and may be in other files', () => {
  assert.deepEqual(
    citedKeys('\\aussen{x}{a}\n\\quelle{b}', [
      { path: 'my.sty', text: '\\newcommand{\\aussen}[2]{#1 \\quelle{#2}}\n% \\newcommand{\\quelle}[1]{#1}' },
      { path: 'pre.tex', text: '\\newcommand{\\quelle}[1]{\\cite{#1}}' },
    ]),
    ['a@main.tex:1', 'b@main.tex:2']
  )
})

test('own commands named like citations follow their definition', () => {
  assert.deepEqual(citedKeys(String.raw`\newcommand{\citeneeded}{[?]} \newcommand{\pagecite}[2]{\cite[#1]{#2}}
\newcommand{\nameonly}[1]{\textbf{#1}} \let\oldcite\cite \renewcommand{\cite}[1]{\oldcite{#1}}
x\citeneeded{no} \pagecite{12}{a} \nameonly{no} \cite{b}`), ['a@main.tex:3', 'b@main.tex:3'])
})

test('commands that call each other in a circle do no harm', () => {
  assert.deepEqual(citedKeys(String.raw`\newcommand{\p}[1]{\q{#1}}\newcommand{\q}[1]{\p{#1}} \p{x} \cite{a}`), ['a@main.tex:1'])
})
