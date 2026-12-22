import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeUploadLink, verifyUploadLink } from '../src/tools.js'

const config = { token: 'secret', publicUrl: 'https://tex.example.org' }
const pid = 'a'.repeat(24)
const user = 'b'.repeat(24)

function query(link) {
  return Object.fromEntries(new URL(link).searchParams)
}

test('upload link verifies for its own project and path only', () => {
  const q = query(makeUploadLink(config, pid, 'figures/a b.png', user))
  assert.equal(q.path, 'figures/a b.png')
  assert.ok(verifyUploadLink(config, pid, q))
  assert.ok(!verifyUploadLink(config, pid, { ...q, path: 'main.tex' }))
  assert.ok(!verifyUploadLink(config, 'c'.repeat(24), q))
  assert.ok(!verifyUploadLink(config, pid, { ...q, user: 'c'.repeat(24) }))
  assert.ok(!verifyUploadLink(config, pid, { ...q, path: undefined }))
  assert.ok(!verifyUploadLink({ ...config, token: 'other' }, pid, q))
})

test('expired upload link is refused', () => {
  const q = query(makeUploadLink(config, pid, 'x.png', user))
  assert.ok(!verifyUploadLink(config, pid, { ...q, expires: '1' }))
})

test('no link without PUBLIC_URL', () => {
  assert.equal(makeUploadLink({ token: 's' }, pid, 'x.png', user), null)
})
