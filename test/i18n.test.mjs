import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { EN } from '../src/i18n.en.js'
import { hasEnglish, languageSetting, pickLanguage, t, withLanguage } from '../src/i18n.js'
import { describeScope } from '../src/keys.js'
import { toolLabel, usageTable } from '../src/keysPage.js'
import { renderUsersPage } from '../src/adminPage.js'
import { statusWarnings } from '../src/statusPage.js'

const SOURCES = readdirSync(new URL('../src/', import.meta.url))
  .filter(f => f.endsWith('.js') && !f.startsWith('i18n'))
  .map(f => [f, readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')])
const normalize = s => s.replace(/\s+/g, ' ').trim()
const keys = new Set()
for (const [, text] of SOURCES) {
  for (const m of text.matchAll(/\b[tN]\('((?:[^'\\]|\\.)*)'/g)) keys.add(normalize(m[1]))
}

test('every text marked for translation has an English version', () => {
  assert.ok(keys.size > 300)
  const missing = [...keys].filter(k => !hasEnglish(k))
  assert.deepEqual(missing, [])
})

test('no unused English entries, and placeholders and tags match', () => {
  const unused = Object.keys(EN).filter(k => !keys.has(normalize(k)))
  assert.deepEqual(unused, [])
  const tokens = s => [...s.matchAll(/\{\w+\}|<\/?\w+/g)].map(m => m[0]).sort()
  for (const [de, en] of Object.entries(EN)) assert.deepEqual(tokens(en), tokens(de), de)
})

test('the browser language decides, English otherwise', () => {
  assert.equal(pickLanguage('de-DE,de;q=0.9,en;q=0.8'), 'de')
  assert.equal(pickLanguage('en-US,en;q=0.9,de;q=0.8'), 'en')
  assert.equal(pickLanguage('fr-FR,fr;q=0.9,de;q=0.5'), 'de')
  assert.equal(pickLanguage('fr-FR'), 'en')
  assert.equal(pickLanguage(''), 'en')
  assert.equal(pickLanguage('en;q=0.4,de;q=0.6'), 'de')
  assert.equal(pickLanguage('de;q=0,en'), 'en')
  assert.equal(pickLanguage('en-US', 'de'), 'de')
  assert.equal(languageSetting(undefined), 'auto')
  assert.equal(languageSetting('EN'), 'en')
  assert.throws(() => languageSetting('fr'), /auto, de or en/)
})

test('t() translates and fills in placeholders', () => {
  assert.equal(t('Gut zu wissen'), 'Gut zu wissen')
  withLanguage('en', () => {
    assert.equal(t('Gut zu wissen'), 'Good to know')
    assert.equal(t('{n} Projekte', { n: 3 }), '3 projects')
    assert.equal(t('nicht übersetzt {x}', { x: 1 }), 'nicht übersetzt 1')
    assert.equal(describeScope({ readOnly: true, projectIds: ['a'] }), 'Read-only · 1 project')
    assert.equal(toolLabel('compile'), 'Compiled')
    assert.equal(toolLabel('unknown_tool'), 'unknown_tool')
  })
})

test('pages render in English without German left in the visible text', () => {
  const config = { displayTimeZone: 'UTC', token: 'x'.repeat(32), sourceUrl: 'https://example.org/src' }
  const admin = { _id: 'a1', email: 'admin@example.org' }
  const rows = [{ id: 'u1', name: 'Bob', email: 'bob@example.org', isAdmin: false, status: { key: 'never', label: 'Noch nie angemeldet' },
    passwordLink: null, signUpDate: new Date(), lastSeen: null, loginCount: 0, projectCount: 1, mcpKeys: 0, mcpLastUsedAt: null }]
  const html = withLanguage('en', () => renderUsersPage({ config, admin, rows, nonce: 'n' }))
  assert.match(html, /<html lang="en"/)
  assert.match(html, /All users/)
  const visible = html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ')
  assert.doesNotMatch(visible, /[äöüÄÖÜß]|\b(Nutzer|Konten|Projekte|Zuletzt|Noch)\b/)
  const de = withLanguage('de', () => renderUsersPage({ config, admin, rows, nonce: 'n' }))
  assert.match(de, /<html lang="de"/)
  assert.match(de, /Alle Nutzer/)
  const table = withLanguage('en', () => usageTable([{ at: new Date(), userId: 'u1', tool: 'read_file', ok: false, error: 'x', args: {} }], config))
  assert.match(table, /<th>Time<\/th>/)
  assert.match(table, />Error</)
})

test('status warnings in English', () => {
  const s = { services: [{ name: 'Echtzeit (Editor)', ok: false }], mongo: {}, redis: {}, tex: {}, disks: [], backups: { missing: true } }
  const warnings = withLanguage('en', () => statusWarnings(s))
  assert.deepEqual(warnings, ['Not reachable: Real-time (editor)', 'No backups set up (or the backup folder is not mounted).'])
})
