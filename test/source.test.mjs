import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SOURCE_URL, VERSION, sourceFooter, sourceUrl } from '../src/source.js'

test('SOURCE_URL defaults to this repository and must be http(s)', () => {
  assert.equal(sourceUrl(undefined), DEFAULT_SOURCE_URL)
  assert.equal(sourceUrl(''), DEFAULT_SOURCE_URL)
  assert.equal(sourceUrl('https://git.example.org/me/overleaf-mcp'), 'https://git.example.org/me/overleaf-mcp')
  assert.throws(() => sourceUrl('javascript:alert(1)'), /https:\/\/ or http:\/\//)
  assert.throws(() => sourceUrl('not a url'), /must be a URL/)
})

test('footer links the source and the license, escaped', () => {
  const html = sourceFooter('https://example.org/a?b=1&c="x"')
  assert.match(html, /AGPL-3\.0/)
  assert.match(html, new RegExp(`overleaf-mcp ${VERSION.replace(/\./g, '\\.')}`))
  assert.match(html, /href="https:\/\/example\.org\/a\?b=1&amp;c=&quot;x&quot;"/)
})
