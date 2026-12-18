import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { renderUsersCsv, renderUsersPage, userRows } from '../src/adminPage.js'

const config = { displayTimeZone: 'Europe/Berlin' }
const id = () => new ObjectId()

function users() {
  const admin = id()
  return {
    admin,
    list: [
      { _id: admin, email: 'a@x.org', first_name: 'Ada', last_name: 'A', isAdmin: true, hasPassword: true, confirmed: true,
        signUpDate: new Date('2025-01-01'), lastLoggedIn: new Date('2026-12-01'), lastActive: new Date('2026-12-16'), loginCount: 9, projectCount: 4 },
      { _id: id(), email: 'invited@x.org', hasPassword: false, confirmed: false, signUpDate: new Date('2026-12-15') },
      { _id: id(), email: '=evil@x.org', first_name: '<b>Eve</b>', hasPassword: true, confirmed: false },
    ],
  }
}

test('userRows derives status, last activity and key stats', () => {
  const { admin, list } = users()
  const rows = userRows(list, new Map([[admin.toString(), { count: 2, lastUsedAt: new Date('2026-12-10') }]]))
  assert.deepEqual(rows.map(r => r.status.key), ['active', 'invited', 'unconfirmed'])
  assert.equal(rows[0].lastSeen.toISOString(), '2026-12-16T00:00:00.000Z')
  assert.equal(rows[0].mcpKeys, 2)
  assert.equal(rows[1].mcpKeys, 0)
  assert.equal(rows[1].lastSeen, null)
})

test('page escapes user data and counts', () => {
  const { list } = users()
  const html = renderUsersPage({ config, user: list[0], rows: userRows(list), nonce: 'n', now: new Date('2026-12-17') })
  assert.ok(!html.includes('<b>Eve</b>'))
  assert.ok(html.includes('&lt;b&gt;Eve&lt;/b&gt;'))
  assert.match(html, /<div class="value">3<\/div><div class="label">Konten/)
  assert.match(html, /<div class="value">1<\/div><div class="label">Einladung offen/)
})

test('CSV neutralises formulas and quotes separators', () => {
  const { list } = users()
  list[0].first_name = 'A;"B"'
  const csv = renderUsersCsv(userRows(list))
  assert.ok(csv.startsWith('\ufeffName;E-Mail;'))
  assert.ok(csv.includes(";'=evil@x.org;"))
  assert.ok(csv.includes('"A;""B"" A"'))
})
