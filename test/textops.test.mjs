import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyTextOp, docHash, replacementOp, textOp } from '../src/textops.js'

test('textOp turns the old text into the new one with small components', () => {
  const before = '\\section{Intro}\nThe quick brown fox.\n\\end{document}\n'
  const after = '\\section{Introduction}\nThe quick red fox.\n\\end{document}\n'
  const op = textOp(before, after)
  assert.equal(applyTextOp(before, op), after)
  // Only the changed words, not the whole document
  const touched = op.reduce((n, c) => n + (c.i ?? c.d).length, 0)
  assert.ok(touched < 20, JSON.stringify(op))
  assert.deepEqual(textOp(before, before), [])
})

test('textOp handles inserts at the start and end, deletes and non-ASCII text', () => {
  const cases = [
    ['', 'neu'],
    ['alt', ''],
    ['abc', 'xabcx'],
    ['Grüße 👋 aus München', 'Grüße 🙂 aus Köln'],
    ['line 1\nline 2\nline 3', 'line 1\nline 3\nline 4'],
  ]
  for (const [a, b] of cases) assert.equal(applyTextOp(a, textOp(a, b)), b, `${a} → ${b}`)
})

test('textOp agrees with random edits', () => {
  let seed = 7
  const rnd = n => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n)
  const alphabet = 'ab \n{}\\é'
  for (let round = 0; round < 300; round++) {
    let a = ''
    for (let i = rnd(60); i > 0; i--) a += alphabet[rnd(alphabet.length)]
    let b = a
    for (let k = rnd(5); k > 0; k--) {
      const p = rnd(b.length + 1)
      const del = rnd(4)
      let ins = ''
      for (let i = rnd(4); i > 0; i--) ins += alphabet[rnd(alphabet.length)]
      b = b.slice(0, p) + ins + b.slice(p + del)
    }
    assert.equal(applyTextOp(a, textOp(a, b)), b)
  }
})

test('large rewrites fall back to one replacement', () => {
  const a = 'x'.repeat(50000) + 'A'.repeat(30000) + 'y'.repeat(10)
  const b = 'x'.repeat(50000) + 'B'.repeat(30000) + 'y'.repeat(10)
  const op = textOp(a, b)
  assert.deepEqual(op, [
    { p: 50000, d: 'A'.repeat(30000) },
    { p: 50000, i: 'B'.repeat(30000) },
  ])
  assert.equal(applyTextOp(a, op), b)
})

test('applyTextOp rejects a delete that does not match', () => {
  assert.throws(() => applyTextOp('abc', [{ p: 0, d: 'x' }]), /does not match/)
})

test('docHash matches the git blob hash document-updater checks', () => {
  // printf 'hello' | git hash-object --stdin
  assert.equal(docHash('hello'), 'b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0')
})

test('textOp stays fast on large changes that differ everywhere', () => {
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const randomText = n => Array.from({ length: n }, () => 'abcdefgh'[Math.floor(rnd() * 8)]).join('')
  let a = ''
  let b = ''
  for (let k = 0; k < 40; k++) {
    a += `line ${k}\n${randomText(1990)}\n`
    b += `line ${k}\n${randomText(1990)}\n`
  }
  const started = performance.now()
  const op = textOp(a, b)
  assert.ok(performance.now() - started < 1000, 'bounded by the time budget')
  assert.equal(applyTextOp(a, op), b)
})

test('changes far apart in a long text stay small components', () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `Line ${i} of a long thesis.`)
  const a = lines.join('\n')
  const changed = [...lines]
  changed[10] = 'Line 10 of a short thesis.'
  changed[1990] = 'A new line.\n' + changed[1990]
  const b = changed.join('\n')
  const op = textOp(a, b)
  assert.equal(applyTextOp(a, op), b)
  assert.ok(op.every(c => (c.i ?? c.d).length < 20), JSON.stringify(op))
})

test('replacementOp changes the text at the given place only', () => {
  const text = 'aaa bbb aaa'
  const op = replacementOp(8, 'aaa', 'aXa')
  assert.deepEqual(op, [{ p: 9, d: 'a' }, { p: 9, i: 'X' }])
  assert.equal(applyTextOp(text, op), 'aaa bbb aXa')
  assert.deepEqual(replacementOp(4, 'bbb', 'bbb'), [])
})

test('textOp agrees with random multi-line edits of all sizes', () => {
  let seed = 11
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const pick = s => s[Math.floor(rnd() * s.length)]
  const randomText = n => Array.from({ length: n }, () => pick('ab \nc')).join('')
  for (let round = 0; round < 200; round++) {
    const a = randomText(Math.floor(rnd() * 12000))
    let b = a
    for (let k = Math.floor(rnd() * 5); k >= 0; k--) {
      const at = Math.floor(rnd() * (b.length + 1))
      const del = Math.floor(rnd() * (rnd() < 0.2 ? 6000 : 30))
      b = b.slice(0, at) + randomText(Math.floor(rnd() * (rnd() < 0.2 ? 6000 : 30))) + b.slice(at + del)
    }
    assert.equal(applyTextOp(a, textOp(a, b)), b)
  }
})
