import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import {
  formatBytes,
  renderProjectsCsv,
  renderProjectsPage,
  renderUserPage,
  renderUsersCsv,
  renderUsersPage,
  userRows,
} from '../src/adminPage.js'

const config = { displayTimeZone: 'Europe/Berlin', token: 'x'.repeat(40), userEmail: 'a@x.org' }
const id = () => new ObjectId()

function users() {
  const admin = id()
  return {
    admin,
    list: [
      { _id: admin, email: 'a@x.org', first_name: 'Ada', last_name: 'A', isAdmin: true,
        signUpDate: new Date('2025-01-01'), lastLoggedIn: new Date('2026-12-01'), lastActive: new Date('2026-12-16'), loginCount: 9, projectCount: 4 },
      { _id: id(), email: 'invited@x.org', signUpDate: new Date('2026-12-15'), loginCount: 0 },
      { _id: id(), email: '=evil@x.org', first_name: '<b>Eve</b>', lastLoggedIn: new Date('2026-01-01'), loginCount: 1 },
    ],
  }
}

test('userRows derives status, last activity, keys and open links', () => {
  const { admin, list } = users()
  const invited = list[1]._id.toString()
  const rows = userRows(
    list,
    new Map([[admin.toString(), { count: 2, lastUsedAt: new Date('2026-12-10') }]]),
    new Map([[invited, { count: 1, expiresAt: new Date('2026-12-22') }]])
  )
  assert.deepEqual(rows.map(r => r.status.key), ['active', 'never', 'active'])
  assert.equal(rows[0].lastSeen.toISOString(), '2026-12-16T00:00:00.000Z')
  assert.equal(rows[0].mcpKeys, 2)
  assert.equal(rows[1].passwordLink.count, 1)
  assert.equal(rows[1].lastSeen, null)
})

test('users page escapes user data and counts', () => {
  const { list } = users()
  const html = renderUsersPage({ config, admin: list[0], rows: userRows(list), nonce: 'n', now: new Date('2026-12-17') })
  assert.ok(!html.includes('<b>Eve</b>'))
  assert.ok(html.includes('&lt;b&gt;Eve&lt;/b&gt;'))
  assert.match(html, /<div class="value">3<\/div><div class="label">Konten/)
  assert.match(html, /<div class="value">1<\/div><div class="label">noch nie angemeldet/)
  assert.ok(html.includes(`/mcp/admin/users/${list[1]._id}`))
})

test('users page and CSV show projects shared with an account', () => {
  const { list } = users()
  list[1].sharedProjectCount = 2
  const rows = userRows(list)
  assert.equal(rows[0].sharedProjectCount, 0)
  const html = renderUsersPage({ config, admin: list[0], rows, nonce: 'n', now: new Date('2026-12-17') })
  assert.match(html, /<td data-sort="2" class="num">0<div class="small">\+2 geteilt<\/div><\/td>/)
  assert.match(html, /<td data-sort="4" class="num">4<\/td>/)
  const csv = renderUsersCsv(rows)
  assert.ok(csv.includes(';Projekte;Geteilte Projekte;'))
  assert.ok(csv.includes(';0;0;2;0;'))
})

test('users CSV neutralises formulas and quotes separators', () => {
  const { list } = users()
  list[0].first_name = 'A;"B"'
  const csv = renderUsersCsv(userRows(list))
  assert.ok(csv.startsWith('\ufeffName;E-Mail;'))
  assert.ok(csv.includes(";'=evil@x.org;"))
  assert.ok(csv.includes('"A;""B"" A"'))
})

test('user page hides the admin switch for yourself and carries a form token', () => {
  const { list } = users()
  const admin = list[0]
  const own = renderUserPage({ config, admin, user: admin, projects: [], keys: [], nonce: 'n' })
  assert.ok(own.includes('Deine eigenen Admin-Rechte'))
  assert.ok(!own.includes('Admin-Rechte entziehen</button>'))
  const other = renderUserPage({
    config,
    admin,
    user: list[2],
    projects: [{ id: 'p1', name: '<i>P</i>', access: 'readOnly', members: 2, owner: admin, lastUpdated: null }],
    keys: [{ _id: id(), name: 'k', hint: 'abcdef', createdAt: new Date(), lastUsedAt: null }],
    newLink: { url: 'https://tex.example.org/user/password/set?passwordResetToken=t', expiresAt: new Date() },
    nonce: 'n',
  })
  assert.ok(other.includes('Zum Admin machen'))
  assert.match(other, /name="form_token" value="[0-9a-f]{64}"/)
  assert.ok(other.includes('&lt;i&gt;P&lt;/i&gt;'))
  assert.ok(other.includes('passwordResetToken=t'))
  assert.ok(other.includes('Lesen'))
})

test('projects page and CSV', () => {
  const admin = users().list[0]
  const projects = [
    { id: 'a', name: 'Thesis', owner: admin, ownerId: String(admin._id), members: 3, linkSharing: true, docs: 4, files: 2,
      size: 2048, storedBytes: 4096, created: new Date('2024-01-01'), lastUpdated: new Date('2026-12-01'), lastUpdatedBy: admin, lastOpened: null, state: 'active' },
    { id: 'b', name: 'Old', owner: null, ownerId: null, members: 1, linkSharing: false, docs: 1, files: 0,
      size: 10, storedBytes: 10, created: new Date('2020-01-01'), lastUpdated: new Date('2021-01-01'), lastUpdatedBy: null, lastOpened: null, state: 'trashed' },
  ]
  const html = renderProjectsPage({ config, admin, projects, deletedCount: 5, nonce: 'n', now: new Date('2026-12-17') })
  assert.match(html, /<div class="value">1<\/div><div class="label">seit 365 Tagen unverändert/)
  assert.match(html, /<div class="value">1<\/div><div class="label">geteilt/)
  assert.ok(html.includes('data-tags="trashed stale"'))
  const csv = renderProjectsCsv(projects)
  assert.ok(csv.split('\r\n')[1].startsWith('Thesis;a;Ada A;a@x.org;Aktiv;3;ja;4;2;2048;4096;'))
})

test('formatBytes', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1536), '1,5 KB')
  assert.equal(formatBytes(5 * 1024 ** 3), '5 GB')
})
