import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RULES, lintLatex } from '../src/latexLint.js'
import { registerLintTools } from '../src/lintTools.js'
import { collectTools, fakeOverleaf } from './helpers.mjs'

const lint = (body, options = {}) => lintLatex([{ path: 'main.tex', text: body }], { mainPath: 'main.tex', ...options })
const rules = (body, options) => lint(body, options).map(f => `${f.rule}:${f.line}`)
const R = String.raw

test('clean text gives no findings', () => {
  const clean = R`\documentclass[a4paper]{article}
\usepackage{graphicx,amsmath}
\newcommand{\bfs}[1]{\begin{center}#1}
\newcommand\foo{{\bf x}}
\def\bar#1{\begin{quote}#1}
\newenvironment{mine}{\begin{quote}}{\end{quote}}
\begin{document}
Hello ''world'', see Figure~\ref{fig:a}, pages 3--5, on 2020-01-05 at 5-10-15 or 555-1234-5.
\begin{figure}\includegraphics[width=.5\textwidth]{img/plot}\caption{A}\label{fig:a}\end{figure}
$\sin x + x_{max} + \text{max of } y$ and \(a\) \[ b \] line \\[2pt] next, cost \$5 and \$6.
\begin{align} a &= b \\ \label{eq:max} \end{align} See \eqref{eq:max}, e.g.\ this~\cite{x}.
\verb|"..." $| \begin{verbatim} \begin{x} ... "a" \end{verbatim}
% "comment" ... \begin{y} $
\url{http://x.org/a...b} \dots
\end{document} \begin{z}`
  assert.deepEqual(lint(clean, { paths: ['img/plot.pdf'] }), [])
})

test('structure: environments, braces, math', () => {
  assert.deepEqual(rules(R`\begin{a}
\begin{b}
\end{a}`), ['unclosed-environment:2'])
  assert.deepEqual(rules('\\end{a}\n\\begin{c}'), ['unclosed-environment:1', 'unclosed-environment:2'])
  assert.deepEqual(rules('a {b\n\nc'), ['unbalanced-braces:1'])
  assert.deepEqual(rules('a \\{ b\nc}'), ['unbalanced-braces:2'])
  assert.deepEqual(rules('ok $a$\nbad $b\n\nnew $c$ fine'), ['unclosed-math:2'])
})

test('labels, references and files across the project', () => {
  const files = [
    { path: 'main.tex', text: R`\graphicspath{{img/}}
\input{ch/one}\input{ch/two} \input{glyphtounicode}
\begin{document}
\label{a}\ref{a} \ref{nope} \cref{a,b,gone} \hyperref[lost]{x} \includegraphics{pic} \includegraphics{nopic}
\newcommand{\sec}[1]{\section{#1}\label{sec:#1}} \ref{sec:intro}
\begin{lstlisting}[label=lst:x]
\ref{no}
\end{lstlisting} \ref{lst:x}
\end{document}` },
    { path: 'ch/one.tex', text: 'x\n\\label{b}\n\\label{a}' },
  ]
  const found = lintLatex(files, { mainPath: 'main.tex', paths: ['main.tex', 'ch/one.tex', 'img/pic.png'] })
  assert.deepEqual(
    found.filter(f => f.severity === 'error').map(f => [f.rule, f.file, f.line, f.detail]),
    [
      ['duplicate-label', 'ch/one.tex', 3, 'a, first set at main.tex:4'],
      ['missing-file', 'main.tex', 2, 'ch/two.tex'],
      ['missing-file', 'main.tex', 4, 'nopic'],
      ['undefined-reference', 'main.tex', 4, 'nope'],
      ['undefined-reference', 'main.tex', 4, 'gone'],
      ['undefined-reference', 'main.tex', 4, 'lost'],
    ]
  )
  assert.deepEqual(rules(R`\externaldocument{other}\ref{x}`), [])
})

test('obsolete things, math and floats', () => {
  assert.deepEqual(rules(R`\usepackage{epsfig, amsmath}
{\bf x} $$a$$
\begin{eqnarray} sin(x) + \log max \end{eqnarray}
\begin{table}
\label{t}
\caption{x}\end{table}`), [
    'obsolete-package:1', 'display-dollars:2', 'obsolete-command:2', 'obsolete-command:3', 'math-function:3', 'math-function:3', 'label-before-caption:5',
  ])
})

test('typography', () => {
  assert.deepEqual(rules('He said "yes" ... in 3-5 days .\nSmith et al. show \\footnote{x} it \\cite{a}. See Figure \\ref{x}. \\label{x}\nas in Table\n\\ref{x}'), [
    'straight-quotes:1', 'straight-quotes:1', 'ellipsis:1', 'number-range:1', 'space-before-punctuation:1',
    'space-before-punctuation:2', 'missing-tie:2', 'missing-tie:2', 'abbreviation-space:2', 'missing-tie:3',
  ])
})

test('German: " is a shorthand, z.B. needs a thin space', () => {
  const found = lint(R`\usepackage[ngerman]{babel}
\begin{document} "a z.B. hier, z.\,B. dort, Smith et al. sagen "` + '`ja"\' \\end{document}')
  assert.deepEqual(found.map(f => [f.rule, f.detail]), [['abbreviation-space', 'z.B. → z.\\,B.']])
})

test('options: one file, severity; every rule is described', () => {
  assert.deepEqual(rules('... {\\bf x} \\ref{x}', { severity: 'warning' }), ['undefined-reference:1', 'obsolete-command:1'])
  assert.deepEqual(rules('...', { only: 'other.tex' }), [])
  for (const [severity, text] of Object.values(RULES)) assert.ok(['error', 'warning', 'style'].includes(severity) && text)
})

test('lint_latex groups findings by rule', async () => {
  const call = collectTools(s => registerLintTools(s, fakeOverleaf({ 'main.tex': 'a ... b\n\\ref{x}' + ' ...'.repeat(30), 'refs.bib': '"..."' })))
  const report = await call('lint_latex', { project: 'P' })
  assert.deepEqual(report.map(r => [r.rule, r.count, r.places.length, r.more]), [['undefined-reference', 1, 1, undefined], ['ellipsis', 31, 25, 6]])
  assert.equal(report[0].places[0], 'main.tex:2: x')
  await assert.rejects(call('lint_latex', { project: 'P', path: 'no.tex' }), /No LaTeX document/)
  assert.match(await collectTools(s => registerLintTools(s, fakeOverleaf({ 'main.tex': 'fine' })))('lint_latex', { project: 'P' }), /No problems/)
})

test('broken input does not take quadratic time', () => {
  const start = Date.now()
  for (const piece of ['{ [ ( \\begin{a} ', '\\cite[', '\\begin{figure}', '$x$ ', '\\label{#1a}\\ref{x}']) {
    lint(piece.repeat(Math.ceil(100000 / piece.length)))
  }
  assert.ok(Date.now() - start < 8000, `${Date.now() - start} ms`)
})
