import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { backupDate, backupWarnings, fingerprint, migrationDate, parseTexVersion } from '../src/status.js'
import { renderStatusPage, statusWarnings } from '../src/statusPage.js'

const config = { displayTimeZone: 'Europe/Berlin', token: 'x'.repeat(40) }
const admin = { _id: new ObjectId(), email: 'a@x.org', isAdmin: true }
const now = new Date('2026-12-18T12:00:00Z')

test('parseTexVersion reads the first log line', () => {
  const log = 'This is pdfTeX, Version 3.141592653-2.6-1.40.29 (TeX Live 2026) (preloaded format=pdflatex 2026.8.27)  18 DEC 2026 19:37\nentering extended mode\n'
  const v = parseTexVersion(log)
  assert.equal(v.engine, 'pdfTeX')
  assert.equal(v.version, '3.141592653-2.6-1.40.29')
  assert.equal(v.distribution, 'TeX Live 2026')
  assert.equal(parseTexVersion('nothing'), null)
})

test('migration dates, backup dates and fingerprints', () => {
  assert.equal(migrationDate('20260618090000_unset_reference_settings_migrated_flag'), '2026-06-18')
  assert.equal(migrationDate(null), null)
  assert.equal(backupDate('2026-12-18_031700').getHours(), 3)
  assert.equal(backupDate('latest'), null)
  assert.equal(fingerprint({ version: '6.3.4', migration: 'm1' }), '6.3.4 / m1')
  assert.equal(fingerprint({}), '? / ?')
})

test('backupWarnings: failed run, none yet, too old, fine', () => {
  assert.deepEqual(backupWarnings({ missing: true }, now), [])
  assert.match(backupWarnings({ lastRun: { status: 'failed', error: 'disk full' }, backups: [{ name: '2026-12-18_030000', startedAt: '2026-12-18T02:00:00Z' }] }, now)[0], /disk full/)
  assert.match(backupWarnings({ lastRun: { status: 'ok' }, backups: [] }, now)[0], /noch kein/)
  assert.match(backupWarnings({ lastRun: { status: 'ok' }, backups: [{ name: 'x', startedAt: '2026-12-15T02:00:00Z' }] }, now)[0], /älter als 36/)
  assert.deepEqual(backupWarnings({ lastRun: { status: 'ok' }, backups: [{ name: 'x', startedAt: '2026-12-18T02:00:00Z' }] }, now), [])
})

function snapshot(overrides = {}) {
  return {
    services: [
      { key: 'web', name: 'Web', ok: true, ms: 3, detail: 'HTTP 200' },
      { key: 'chat', name: 'Chat', ok: true, ms: 4, detail: 'HTTP 200' },
    ],
    mongo: { value: { version: '8.0.4', storageBytes: 1e6, fsUsedBytes: 50e9, fsTotalBytes: 100e9 } },
    redis: { value: { version: '7.4.1', usedMemory: '2M' } },
    overleaf: { value: { version: '6.3.4', source: 'config/version des Toolkits', migration: '20260618090000_x', migrationDate: '2026-06-18' } },
    tex: { value: { distribution: 'TeX Live 2026', line: 'This is pdfTeX, Version 3 (TeX Live 2026)' } },
    disks: [{ label: 'Backup-Ordner', path: '/backups', totalBytes: 100e9, freeBytes: 40e9 }],
    backups: {
      lastRun: { status: 'ok', startedAt: '2026-12-18T02:00:00Z' },
      dest: '/var/backups/overleaf',
      keepDaily: 7,
      keepWeekly: 4,
      backups: [{ name: '2026-12-18_030000', startedAt: '2026-12-18T02:00:00Z', bytes: 2048 }],
    },
    selfcheck: { at: new Date('2026-12-18T06:00:00Z'), ok: true, trigger: 'timer', checks: [{ name: 'MongoDB', ok: true, ms: 1, detail: 'ping' }] },
    passed: { at: new Date('2026-12-18T06:00:00Z') },
    version: { fingerprint: '6.3.4 / m', version: { version: '6.3.4' }, since: new Date('2026-12-01') },
    ...overrides,
  }
}

test('statusWarnings is empty when all is well', () => {
  assert.deepEqual(statusWarnings(snapshot(), now), [])
})

test('statusWarnings: service down, upgrade without passed check, full disk, no backups', () => {
  const s = snapshot({
    services: [{ name: 'Chat', ok: false, ms: 5000, detail: 'timeout' }],
    version: {
      fingerprint: '6.4.0 / m2',
      version: { version: '6.4.0' },
      since: new Date('2026-12-18T08:00:00Z'),
      previous: { fingerprint: '6.3.4 / m', version: { version: '6.3.4' } },
    },
    disks: [{ label: 'Backup-Ordner', totalBytes: 100, freeBytes: 5 }],
    backups: { missing: true },
  })
  const w = statusWarnings(s, now).join('\n')
  assert.match(w, /Nicht erreichbar: Chat/)
  assert.match(w, /6\.3\.4 → 6\.4\.0/)
  assert.match(w, /über 90 %/)
  assert.match(w, /Keine Backups/)
})

test('renderStatusPage escapes text and shows backups and the self-check form', () => {
  const html = renderStatusPage({
    config,
    admin,
    nonce: 'n0nce',
    now,
    s: snapshot({ tex: { error: '<script>x</script>' } }),
  })
  assert.ok(!html.includes('<script>x</script>'))
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;'))
  assert.ok(html.includes('action="/mcp/admin/status/selfcheck"'))
  assert.ok(html.includes('name="form_token"'))
  assert.ok(html.includes('2026-12-18_030000'))
  assert.ok(html.includes('/var/backups/overleaf'))
  // CSP forbids inline style attributes
  assert.ok(!/ style="/.test(html))
})

test('renderStatusPage explains how to set up backups when none are mounted', () => {
  const html = renderStatusPage({ config, admin, nonce: 'n', now, s: snapshot({ backups: { missing: true } }) })
  assert.ok(html.includes('--backup-dir'))
})
