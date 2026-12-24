import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { AdminLog } from '../src/adminLog.js'
import { adminLogTable } from '../src/adminPage.js'
import { renderAdminLogPage } from '../src/adminLogPage.js'
import { updateNotice } from '../src/statusPage.js'
import { fetchLatestVersion, parseVersion, updateInfo } from '../src/updates.js'
import { withLanguage } from '../src/i18n.js'

const config = { displayTimeZone: 'UTC' }
const admin = { _id: new ObjectId(), email: 'root@example.org' }
const target = { _id: new ObjectId(), email: 'bob@example.org' }

test('AdminLog stores who did what, and a broken database stops nothing', async t => {
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  const stored = []
  const log = new AdminLog({ collection: () => ({ insertOne: async e => stored.push(e) }) })
  await log.record({ admin, action: 'key-revoked', target, detail: 'Laptop' })
  assert.equal(stored[0].adminEmail, 'root@example.org')
  assert.equal(stored[0].targetId, target._id)
  assert.equal(stored[0].detail, 'Laptop')
  assert.ok(stored[0].at instanceof Date)
  await new AdminLog({ collection: () => ({ insertOne: async () => { throw new Error('down') } }) }).record({ admin, action: 'x', target })
  await new AdminLog({ collection: () => ({}) }, { days: 0 }).record({ admin, action: 'x', target })
})

test('the log table escapes values and names the action in the page language', () => {
  const entry = { at: new Date(), adminId: admin._id, adminEmail: admin.email, action: 'admin-granted', targetId: target._id, targetEmail: '<b>@x', detail: '<i>' }
  const html = adminLogTable([entry], config, { filterable: true })
  assert.ok(html.includes('Admin-Rechte gegeben'))
  assert.ok(html.includes('&lt;b&gt;@x') && html.includes('&lt;i&gt;'))
  assert.ok(!/<b>|<i>/.test(html))
  const page = withLanguage('en', () => renderAdminLogPage({ config, admin, entries: [entry], days: 365, nonce: 'n' }))
  assert.ok(page.includes('Granted admin rights') && page.includes('after 365 days'))
  assert.ok(renderAdminLogPage({ config, admin, entries: [], days: 0, nonce: 'n' }).includes('ADMIN_LOG_DAYS=0'))
})

test('updateInfo compares versions', () => {
  assert.deepEqual(parseVersion('6.3.4-with-texlive-20261201'), [6, 3, 4])
  assert.equal(parseVersion('latest'), null)
  assert.equal(updateInfo('6.4.1', '6.4.1').available, false)
  assert.equal(updateInfo('6.10.0', '6.9.9').available, false)
  assert.equal(updateInfo('6.4.0', '6.4.1').available, true)
  assert.deepEqual(updateInfo('5.5.4-own', '6.4.1'), {
    available: true, latest: '6.4.1', major: true, ownImage: true,
    notes: 'https://docs.overleaf.com/on-premises/release-notes/release-notes-6.x.x',
  })
  assert.equal(updateInfo(null, '6.4.1'), null)
  assert.equal(updateInfo('6.4.1', undefined), null)
})

test('the update notice appears only for a newer version', () => {
  assert.equal(updateNotice('6.4.1', { version: '6.4.1' }), '')
  assert.equal(updateNotice('6.4.1', null), '')
  const html = updateNotice('6.4.0', { version: '6.4.1' })
  assert.ok(html.includes('Overleaf 6.4.1 ist verfügbar'))
  assert.ok(!html.includes('großer Versionssprung') && !html.includes('eigenes Image'))
})

test('fetchLatestVersion accepts only a version', async () => {
  const answer = (body, status = 200) => ({ fetchFn: async () => new Response(body, { status }) })
  assert.equal(await fetchLatestVersion(answer('6.4.1\n')), '6.4.1')
  await assert.rejects(fetchLatestVersion(answer('<html>')), /unexpected/)
  await assert.rejects(fetchLatestVersion(answer('', 404)), /404/)
})
