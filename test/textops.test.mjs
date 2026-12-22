import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyTextOp, docHash, textOp } from '../src/textops.js'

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
