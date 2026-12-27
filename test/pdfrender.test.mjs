import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { closePdf, openPdf, parsePages, renderPage, PageSpecError, MAX_PAGES_PER_CALL } from '../src/pdfrender.js'

test('parsePages accepts single pages, ranges and lists', () => {
  assert.deepEqual(parsePages(undefined, 3), [1])
  assert.deepEqual(parsePages('2', 3), [2])
  assert.deepEqual(parsePages('3, 1-2', 3), [1, 2, 3])
})

test('parsePages rejects bad input', () => {
  assert.throws(() => parsePages('abc', 3), PageSpecError)
  assert.throws(() => parsePages('4', 3), /has 3 page/)
  assert.throws(() => parsePages('3-2', 3), PageSpecError)
  assert.throws(() => parsePages(`1-${MAX_PAGES_PER_CALL + 1}`, 99), /At most/)
})

test('renders a page of a LaTeX PDF as PNG', async () => {
  const pdf = await openPdf(fs.readFileSync(new URL('./fixtures/two-pages.pdf', import.meta.url)))
  try {
    assert.equal(pdf.numPages, 2)
    const image = await renderPage(pdf, 2, 72)
    assert.equal(image.mimeType, 'image/png')
    assert.equal(image.width, 596)
    assert.ok(Buffer.from(image.data, 'base64').subarray(1, 4).toString() === 'PNG')
  } finally {
    await closePdf(pdf)
  }
})
