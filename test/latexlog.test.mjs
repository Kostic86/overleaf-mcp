// Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseLatexLog, summariseLog } from '../src/latexlog.js'

// Log of test/fixtures/inputs-src/main.tex, compiled with
// pdflatex -file-line-error -interaction=nonstopmode
const inputsLog = readFileSync(new URL('./fixtures/inputs.log', import.meta.url), 'utf8')

test('errors carry file, line and context', () => {
  const { errors } = parseLatexLog(inputsLog)
  assert.deepEqual(errors, [
    { file: 'sections/b.tex', line: 5, message: 'Undefined control sequence.', context: 'l.5 \\undefinedmacro' },
  ])
})

test('warnings with an input line are tied to the file being read', () => {
  const { warnings } = parseLatexLog(inputsLog)
  const ref = warnings.find(w => w.message.startsWith('Reference'))
  assert.equal(ref.file, 'sections/a.tex')
  assert.equal(ref.line, 5)
  const multiLine = warnings.find(w => w.kind === 'Package lipsum Warning')
  assert.match(multiLine.message, /will be used instead\.$/)
})

test('bad boxes get file, line and size, and the position survives \\input', () => {
  const { badBoxes } = parseLatexLog(inputsLog)
  const overfull = badBoxes.filter(b => b.type === 'Overfull \\hbox')
  assert.deepEqual(
    overfull.map(b => [b.file, b.line, b.amount]),
    [
      ['sections/a.tex', 3, '138.78145pt'],
      ['sections/b.tex', 3, '12.6761pt'],
      ['main.tex', 11, '64.84254pt'],
    ],
  )
})

test('summary groups repeated bad boxes and lists overfull ones first, largest first', () => {
  const summary = summariseLog(inputsLog)
  assert.deepEqual(
    summary.badBoxes.map(b => [b.type, b.file, b.line, b.count]),
    [
      ['Overfull \\hbox', 'sections/a.tex', 3, 1],
      ['Overfull \\hbox', 'main.tex', 11, 1],
      ['Overfull \\hbox', 'sections/b.tex', 3, 1],
      ['Underfull \\hbox', 'sections/b.tex', 3, 11],
    ],
  )
  assert.equal(summary.counts.badBoxes, 14)
  assert.equal(summary.counts.overfullBoxes, 3)
})

test('boxes built while a page is output get the page number', () => {
  const log = [
    '(./main.tex',
    ' [1.1{/usr/share/texlive/texmf-dist/fonts/map/pdftex/updmap/pdftex.map}]',
    'Underfull \\vbox (badness 10000) has occurred while \\output is active []',
    '',
    ' [2.2]',
    'Underfull \\vbox (badness 1199) has occurred while \\output is active []',
    '',
    '[3 <./figures/plot.png>]',
    'Overfull \\vbox (1.3665pt too high) has occurred while \\output is active []',
    '',
    '(./main.bbl',
    'Underfull \\hbox (badness 10000) in paragraph at lines 170--178',
    '[]\\T1/cmr/m/n/9 (unbalanced [text in the box',
    '',
    ') [4.4] )',
  ].join('\n')
  const { badBoxes } = parseLatexLog(log)
  assert.deepEqual(
    badBoxes.map(b => [b.type, b.file, b.page ?? b.line]),
    [
      ['Underfull \\vbox', 'main.tex', 2],
      ['Underfull \\vbox', 'main.tex', 3],
      ['Overfull \\vbox', 'main.tex', 4],
      ['Underfull \\hbox', 'main.bbl', 170],
    ],
  )
})

test('lines wrapped by TeX at 79 characters are joined again', () => {
  const longPath = './chapters/' + 'a'.repeat(70) + '/chapter.tex'
  const wrapped = ('(' + longPath).match(/.{1,79}/g).join('\n')
  const log = wrapped + '\nOverfull \\hbox (1.0pt too wide) in paragraph at lines 7--8\n\n)'
  const { badBoxes } = parseLatexLog(log)
  assert.equal(badBoxes[0].file, longPath.slice(2))
})
