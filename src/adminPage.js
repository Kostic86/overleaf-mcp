// Admin pages under /mcp/admin, for Overleaf admins only. Overleaf
// Community Edition has no user or project lists (they are part of
// Server Pro).
//
//   /mcp/admin/users         all accounts
//   /mcp/admin/users/:id     one account: projects, MCP keys, actions
//   /mcp/admin/projects      all projects with owner, members and size
//   /mcp/admin/usage         log of MCP tool calls
//   /mcp/admin/status        services, versions, disks, backups (statusPage.js)
//
// Login works as on /mcp/keys: the browser's Overleaf session cookie is
// checked with Overleaf itself, then the account must have isAdmin set.
// Forms carry a token tied to the admin and are refused from other sites.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { ObjectId } from 'mongodb'
import {
  baseUrl,
  escapeHtml,
  formatDate,
  overleafUserFromSession,
  sameOrigin,
  sendPage,
  toolLabel,
  usageTable,
} from './keysPage.js'
import { neverLoggedIn } from './overleaf.js'
import { ADMIN_ACTIONS } from './adminLog.js'
import { sourceFooter } from './source.js'
import { lang, locale, t, N } from './i18n.js'
import { THEME_SCRIPT, THEME_STYLE, themeHead } from './theme.js'
import { HEADER_STYLE, offeredAreas, pageHeader } from './header.js'
import { describeScope, isExpired } from './keys.js'

export const BASE = '/mcp/admin'
const ACTIVE_DAYS = 30
const STALE_DAYS = 365
const DAY_MS = 24 * 60 * 60 * 1000

// Extra pages (status, backups) register here so the menu shows them
const extraNav = []
// Set by adminRouter; what the header and footer depend on
let pageConfig = {}
export function addAdminNavItem(item) {
  extraNav.push(item)
}

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

function fullName(u) {
  return [u?.first_name, u?.last_name].filter(Boolean).join(' ')
}

export function displayName(u) {
  return fullName(u) || u?.email || t('gelöschtes Konto')
}

/** Last sign of life: lastActive (newer Overleaf versions) or the last login. */
function lastSeen(u) {
  const dates = [u.lastActive, u.lastLoggedIn].filter(Boolean).map(d => new Date(d))
  return dates.length ? new Date(Math.max(...dates)) : null
}

function status(u) {
  return neverLoggedIn(u)
    ? { key: 'never', label: N('Noch nie angemeldet') }
    : { key: 'active', label: N('Aktiv') }
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** i
  return `${value.toLocaleString(locale(), { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`
}

function sortValue(date) {
  return date ? new Date(date).toISOString() : ''
}

const ACCESS_LABELS = {
  owner: N('Besitzer'),
  readAndWrite: N('Bearbeiten'),
  review: N('Überprüfen'),
  readOnly: N('Lesen'),
}

const PROJECT_STATES = {
  active: { label: N('Aktiv'), cls: 'active' },
  archived: { label: N('Archiviert'), cls: 'muted' },
  trashed: { label: N('Im Papierkorb'), cls: 'warn' },
}

export function formToken(config, adminId) {
  return createHmac('sha256', config.token).update(`admin-form:${adminId}`).digest('hex')
}

function formTokenValid(config, adminId, given) {
  const expected = Buffer.from(formToken(config, adminId))
  const actual = Buffer.from(String(given || ''))
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/** A CSV cell; values that a spreadsheet would run as a formula get a leading quote. */
function csvCell(value) {
  let s = value == null ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function toCsv(lines) {
  // Semicolons and a byte order mark, so German Excel opens it correctly
  return '\ufeff' + lines.map(line => line.map(csvCell).join(';')).join('\r\n') + '\r\n'
}

function sendCsv(res, name, csv) {
  const day = new Date().toISOString().slice(0, 10)
  res
    .set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}-${day}.csv"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    .send(csv)
}

// -----------------------------------------------------------------------
// Layout
// -----------------------------------------------------------------------

const STYLE = `
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); background: var(--bg); }
  main { max-width: 1240px; margin: 0 auto; padding: 24px; }
  footer.source { max-width: 1240px; margin: 0 auto; padding: 0 24px 24px; color: var(--muted); font-size: 13px; }
  footer.source a { color: inherit; }
  section { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 20px 24px; margin-bottom: 20px; }
  h1 { font-size: 26px; margin: 0 0 16px; }
  h2 { font-size: 18px; margin: 0 0 12px; }
  a { color: var(--link); }
  .muted, .small { color: var(--muted); }
  .small { font-size: 12px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .tile { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; }
  .tile .value { font-size: 28px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .tile .label { color: var(--muted); font-size: 13px; }
  .tools { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 14px; }
  input[type=search], input[type=text], select, .button, button { font: inherit; padding: 7px 12px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--text); }
  input[type=search] { flex: 1; min-width: 220px; }
  .button { text-decoration: none; display: inline-block; }
  button { cursor: pointer; }
  button.primary { background: var(--button); border-color: var(--button); color: #fff; }
  button.primary:hover { background: var(--button-hover); }
  button.danger { color: var(--red); border-color: var(--red-line); }
  .count { margin-left: auto; color: var(--muted); font-size: 13px; }
  .scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-weight: 600; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .03em; white-space: nowrap; }
  th button { all: unset; cursor: pointer; }
  th button:focus-visible { outline: 2px solid var(--green); }
  th[aria-sort=ascending] button::after { content: " ▲"; }
  th[aria-sort=descending] button::after { content: " ▼"; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tbody tr:hover { background: var(--hover); }
  .name { font-weight: 600; }
  .email { color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
  .badge { display: inline-block; font-size: 12px; padding: 1px 8px; border-radius: 10px; border: 1px solid; white-space: nowrap; font-weight: 500; }
  .badge.active { color: var(--green); border-color: var(--green-line); background: var(--green-bg); }
  .badge.never, .badge.warn { color: var(--amber); border-color: var(--amber-line); background: var(--amber-bg); }
  .badge.muted { color: var(--muted); border-color: var(--line); background: var(--bg); }
  .badge.admin { color: var(--surface); background: var(--text); border-color: var(--text); }
  .badge.err { color: var(--red); border-color: var(--red-line); background: var(--red-bg); }
  .ok-mark { color: var(--green); font-weight: 600; }
  .err-mark { color: var(--red); font-weight: 600; }
  tr.failed { background: var(--red-soft); }
  form.filters { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 14px; }
  dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: 6px 20px; margin: 0; }
  dl.facts dt { color: var(--muted); }
  dl.facts dd { margin: 0; }
  .notice { padding: 10px 14px; border-radius: 6px; margin-bottom: 20px; }
  .notice.ok { background: var(--ok-bg); border: 1px solid var(--green-line); }
  .notice.err { background: var(--red-bg); border: 1px solid var(--red-line); }
  .notice.warn { background: var(--amber-bg); border: 1px solid var(--amber-line); }
  .notice.update { background: var(--blue-bg); border: 1px solid var(--blue-line); }
  .notice ul { margin: 4px 0 0; padding-left: 20px; }
  meter { width: 100%; min-width: 120px; }
  .mt { margin-top: 14px; }
  pre { background: var(--code); padding: 10px 12px; border-radius: 4px; overflow-x: auto; font-size: 13px; }
  .newlink { border: 2px solid var(--green); background: var(--green-bg); }
  .copy { display: flex; gap: 8px; align-items: stretch; margin: 8px 0; }
  .copy code { flex: 1; padding: 8px 10px; display: block; background: var(--code); border-radius: 4px; word-break: break-all; font-size: 13px; }
  .actions { display: flex; flex-direction: column; gap: 16px; }
  .action { display: flex; gap: 16px; align-items: center; justify-content: space-between; flex-wrap: wrap; border-top: 1px solid var(--line); padding-top: 16px; }
  .action:first-child { border-top: 0; padding-top: 0; }
  .action p { margin: 0; max-width: 720px; }
  form.stack { display: grid; gap: 10px; max-width: 720px; margin-bottom: 10px; }
  form.stack label { display: grid; gap: 4px; font-weight: 600; font-size: 14px; }
  form.stack input { font-weight: 400; }
  form.stack button { justify-self: start; }
  form.stack p { margin: 0; }
  form.pick { display: flex; gap: 10px; flex-wrap: wrap; align-items: end; }
  form.pick label { display: grid; gap: 4px; font-weight: 600; font-size: 14px; flex: 1 1 260px; max-width: 520px; }
  form.pick select, form.pick input { width: 100%; font-weight: 400; }
  .result { border-top: 1px solid var(--line); padding-top: 16px; margin-top: 18px; }
  .result h3 { font-size: 16px; margin: 0 0 2px; }
  .result p { margin: 0 0 8px; }
  .result ul { margin: 0; padding-left: 20px; }
  .result li { margin: 3px 0; overflow-wrap: anywhere; }
  td.check { width: 34px; }
  form.inline { display: inline; margin: 0; }
`

// Sorting and filtering for tables with data-sort cells and filterable rows
const TABLE_SCRIPT = `
  (function () {
    document.querySelectorAll('table[data-sortable]').forEach(function (table) {
      var tbody = table.tBodies[0]
      var rows = Array.prototype.slice.call(tbody.rows).filter(function (r) { return r.dataset.filter !== undefined })
      var filter = document.getElementById(table.dataset.filterInput)
      var show = document.getElementById(table.dataset.showSelect)
      var count = document.getElementById(table.dataset.count)
      function apply() {
        var q = filter ? filter.value.trim().toLowerCase() : ''
        var mode = show ? show.value : 'all'
        var visible = 0
        rows.forEach(function (r) {
          var ok = (!q || r.dataset.filter.indexOf(q) !== -1) &&
            (mode === 'all' || (' ' + r.dataset.tags + ' ').indexOf(' ' + mode + ' ') !== -1)
          r.hidden = !ok
          if (ok) visible++
        })
        if (count) count.textContent = (document.documentElement.dataset.count || '{n} / {total}').replace('{n}', visible).replace('{total}', rows.length)
      }
      if (filter) filter.addEventListener('input', apply)
      if (show) show.addEventListener('change', apply)
      var headers = Array.prototype.slice.call(table.tHead.rows[0].cells)
      headers.forEach(function (th, col) {
        var button = th.querySelector('button')
        if (!button) return
        button.addEventListener('click', function () {
          var dir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending'
          headers.forEach(function (h) { h.removeAttribute('aria-sort') })
          th.setAttribute('aria-sort', dir)
          var numeric = th.classList.contains('num')
          rows.sort(function (a, b) {
            var x = a.cells[col].dataset.sort, y = b.cells[col].dataset.sort
            var c = numeric ? Number(x) - Number(y) : (x < y ? -1 : x > y ? 1 : 0)
            return dir === 'ascending' ? c : -c
          })
          rows.forEach(function (r) { tbody.appendChild(r) })
        })
      })
      apply()
    })
    document.querySelectorAll('[data-copy]').forEach(function (button) {
      button.addEventListener('click', function () {
        navigator.clipboard.writeText(button.dataset.copy).then(function () {
          var label = button.textContent
          button.textContent = document.documentElement.dataset.copied || 'Copied'
          setTimeout(function () { button.textContent = label }, 1500)
        })
      })
    })
    document.querySelectorAll('form[data-confirm]').forEach(function (form) {
      form.addEventListener('submit', function (event) {
        if (!confirm(form.dataset.confirm)) event.preventDefault()
      })
    })
  })()
`

export function layout({ title, admin, nonce, active, body }) {
  const sections = [
    { key: 'users', href: `${BASE}/users`, label: N('Nutzer') },
    { key: 'projects', href: `${BASE}/projects`, label: N('Projekte') },
    { key: 'usage', href: `${BASE}/usage`, label: N('KI-Nutzung') },
    ...extraNav,
  ].map(item => ({ href: item.href, label: t(item.label), current: item.key === active }))
  const header = pageHeader({ area: 'admin', name: displayName(admin), areas: offeredAreas(pageConfig, { isAdmin: true }), sections })
  return shell({ title: `${title} · ${t('Overleaf-Verwaltung')}`, header, nonce, body, sourceUrl: pageConfig.sourceUrl })
}

/** A whole page around a header and body, in the look of the admin pages. */
export function shell({ title, header, nonce, body, sourceUrl }) {
  return `<!DOCTYPE html>
<html lang="${lang()}" data-copied="${escapeHtml(t('Kopiert'))}" data-count="${escapeHtml(t('{n} von {total}'))}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
${themeHead(nonce)}
<style nonce="${nonce}">${THEME_STYLE}${HEADER_STYLE}${STYLE}</style>
</head>
<body>
${header}
<main>
${body}
</main>
${sourceFooter(sourceUrl)}
<script nonce="${nonce}">${THEME_SCRIPT}${TABLE_SCRIPT}</script>
</body>
</html>`
}

export function tile(value, label) {
  return `<div class="tile"><div class="value">${escapeHtml(value)}</div><div class="label">${escapeHtml(label)}</div></div>`
}

// -----------------------------------------------------------------------
// Users
// -----------------------------------------------------------------------

/** Users joined with their MCP key stats, in the shape the page and CSV use. */
export function userRows(users, keyStats = new Map(), passwordLinks = new Map()) {
  return users.map(u => {
    const id = u._id.toString()
    const keys = keyStats.get(id) || { count: 0, lastUsedAt: null }
    return {
      id,
      name: fullName(u),
      email: u.email,
      isAdmin: Boolean(u.isAdmin),
      status: status(u),
      passwordLink: passwordLinks.get(id) || null,
      signUpDate: u.signUpDate ? new Date(u.signUpDate) : null,
      lastSeen: lastSeen(u),
      loginCount: u.loginCount || 0,
      projectCount: u.projectCount || 0,
      sharedProjectCount: u.sharedProjectCount || 0,
      mcpKeys: keys.count,
      mcpLastUsedAt: keys.lastUsedAt ? new Date(keys.lastUsedAt) : null,
    }
  })
}

export function renderUsersPage({ config, admin, rows, nonce, now = new Date() }) {
  const activeSince = now.getTime() - ACTIVE_DAYS * DAY_MS
  const date = d => escapeHtml(d ? formatDate(d, config) : '–')
  const tiles = [
    tile(rows.length, t('Konten')),
    tile(rows.filter(r => r.lastSeen && r.lastSeen.getTime() >= activeSince).length, t('aktiv in {n} Tagen', { n: ACTIVE_DAYS })),
    tile(rows.filter(r => r.status.key === 'never').length, t('noch nie angemeldet')),
    tile(rows.filter(r => r.isAdmin).length, t('Admins')),
    tile(rows.filter(r => r.mcpKeys > 0).length, t('mit MCP-Schlüssel')),
  ].join('')

  const body = rows.length
    ? rows
        .map(r => {
          const tags = [r.status.key, r.isAdmin && 'admin', r.mcpKeys > 0 && 'mcp'].filter(Boolean).join(' ')
          const link = r.passwordLink
            ? `<div class="small">${t('Link zum Passwortsetzen bis {date}', { date: date(r.passwordLink.expiresAt) })}</div>`
            : ''
          return `<tr data-filter="${escapeHtml(`${r.name} ${r.email}`.toLowerCase())}" data-tags="${tags}">
        <td data-sort="${escapeHtml((r.name || r.email).toLowerCase())}">
          <div class="name"><a href="${BASE}/users/${r.id}">${escapeHtml(r.name || r.email)}</a>${r.isAdmin ? ` <span class="badge admin">${t('Admin')}</span>` : ''}</div>
          <div class="email">${escapeHtml(r.email)}</div>
        </td>
        <td data-sort="${r.status.key}"><span class="badge ${r.status.key}">${escapeHtml(t(r.status.label))}</span>${link}</td>
        <td data-sort="${sortValue(r.signUpDate)}">${date(r.signUpDate)}</td>
        <td data-sort="${sortValue(r.lastSeen)}">${date(r.lastSeen)}</td>
        <td data-sort="${r.loginCount}" class="num">${r.loginCount}</td>
        <td data-sort="${r.projectCount + r.sharedProjectCount}" class="num">${r.projectCount}${r.sharedProjectCount ? `<div class="small">${t('+{n} geteilt', { n: r.sharedProjectCount })}</div>` : ''}</td>
        <td data-sort="${r.mcpKeys}" class="num">${r.mcpKeys ? `${r.mcpKeys}<div class="small">${r.mcpLastUsedAt ? date(r.mcpLastUsedAt) : t('nie benutzt')}</div>` : '–'}</td>
      </tr>`
        })
        .join('')
    : `<tr><td colspan="7" class="muted">${t('Keine Nutzer.')}</td></tr>`

  return layout({
    title: t('Alle Nutzer'),
    admin,
    nonce,
    active: 'users',
    body: `
  <h1>${t('Alle Nutzer')}</h1>
  <div class="tiles">${tiles}</div>
  <section>
    <div class="tools">
      <input type="search" id="filter" placeholder="${t('Name oder E-Mail suchen')}" aria-label="${t('Name oder E-Mail suchen')}">
      <select id="show" aria-label="${t('Anzeigen')}">
        <option value="all">${t('Alle')}</option>
        <option value="active">${t('Aktiv')}</option>
        <option value="never">${t('Noch nie angemeldet')}</option>
        <option value="admin">${t('Admins')}</option>
        <option value="mcp">${t('Mit MCP-Schlüssel')}</option>
      </select>
      <a class="button" href="/admin/register">${t('Nutzer registrieren')}</a>
      <a class="button" href="${BASE}/users.csv">${t('CSV herunterladen')}</a>
      <span class="count" id="count" aria-live="polite"></span>
    </div>
    <div class="scroll">
    <table data-sortable data-filter-input="filter" data-show-select="show" data-count="count">
      <thead><tr>
        <th><button type="button">${t('Name / E-Mail')}</button></th>
        <th><button type="button">${t('Status')}</button></th>
        <th aria-sort="descending"><button type="button">${t('Registriert')}</button></th>
        <th><button type="button">${t('Zuletzt aktiv')}</button></th>
        <th class="num"><button type="button">${t('Logins')}</button></th>
        <th class="num"><button type="button">${t('Projekte')}</button></th>
        <th class="num"><button type="button">${t('MCP-Schlüssel')}</button></th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>
    </div>
    <p class="muted small">${t('„Projekte“ zählt die Projekte, die der Person gehören; darunter steht, wie viele andere mit ihr geteilt sind. „Zuletzt aktiv“ ist der letzte Login oder, bei neueren Overleaf-Versionen, die letzte Aktivität. „Noch nie angemeldet“: Das Konto wurde angelegt, z. B. über „Nutzer registrieren“, aber noch nie benutzt. Ein Klick auf den Namen öffnet Details und Aktionen.')}</p>
  </section>`,
  })
}

export function renderUsersCsv(rows) {
  const iso = d => (d ? d.toISOString() : '')
  return toCsv([
    [t('Name'), t('E-Mail'), t('Admin'), t('Status'), t('Registriert'), t('Zuletzt aktiv'), t('Logins'), t('Projekte'), t('Geteilte Projekte'), t('MCP-Schlüssel'), t('MCP zuletzt benutzt')],
    ...rows.map(r => [
      r.name,
      r.email,
      r.isAdmin ? t('ja') : t('nein'),
      t(r.status.label),
      iso(r.signUpDate),
      iso(r.lastSeen),
      r.loginCount,
      r.projectCount,
      r.sharedProjectCount,
      r.mcpKeys,
      iso(r.mcpLastUsedAt),
    ]),
  ])
}

/** Table of admin log entries, for the log page and the user page. */
export function adminLogTable(entries, config, { filterable = false } = {}) {
  if (!entries.length) return `<p class="muted">${t('Noch keine Einträge.')}</p>`
  const account = (id, email) => `<a href="${BASE}/users/${escapeHtml(id)}">${escapeHtml(email)}</a>`
  const rows = entries
    .map(e => {
      const label = ADMIN_ACTIONS[e.action] ? t(ADMIN_ACTIONS[e.action]) : e.action
      const search = `${e.adminEmail} ${e.targetEmail} ${label} ${e.detail || ''}`.toLowerCase()
      return `<tr data-filter="${escapeHtml(search)}" data-tags="${escapeHtml(e.action)}">
        <td data-sort="${sortValue(e.at)}">${escapeHtml(formatDate(e.at, config))}</td>
        <td>${account(e.adminId, e.adminEmail)}</td>
        <td>${escapeHtml(label)}</td>
        <td>${account(e.targetId, e.targetEmail)}</td>
        <td>${escapeHtml(e.detail || '')}</td>
      </tr>`
    })
    .join('')
  const head = [t('Zeit'), t('Admin'), t('Aktion'), t('Betroffenes Konto'), t('Einzelheiten')]
    .map((label, i) => (filterable ? `<th${i ? '' : ' aria-sort="descending"'}><button type="button">${label}</button></th>` : `<th>${label}</th>`))
    .join('')
  return `<div class="scroll"><table${filterable ? ' data-sortable data-filter-input="filter" data-show-select="show" data-count="count"' : ''}>
    <thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`
}

const DONE_MESSAGES = {
  'admin-on': N('Das Konto hat jetzt Admin-Rechte.'),
  'admin-off': N('Die Admin-Rechte wurden entzogen.'),
  'key-revoked': N('Der Schlüssel wurde widerrufen.'),
  'keys-revoked': N('Alle Schlüssel wurden widerrufen.'),
}

export function renderUserPage({ config, admin, user, projects, keys, usage = null, adminActions = [], passwordLink, newLink, message, error, nonce }) {
  const date = d => escapeHtml(d ? formatDate(d, config) : '–')
  const token = formToken(config, admin._id)
  const isSelf = String(user._id) === String(admin._id)
  const st = status(user)
  const owned = projects.filter(p => p.access === 'owner')
  const shared = projects.filter(p => p.access !== 'owner')
  const action = `${BASE}/users/${user._id}`
  const projectState = p =>
    p.trashed ? ` <span class="badge warn">${t('Papierkorb')}</span>` : p.archived ? ` <span class="badge muted">${t('Archiviert')}</span>` : ''

  const projectTable = (list, withOwner) =>
    list.length
      ? `<div class="scroll"><table>
      <thead><tr><th>${t('Projekt')}</th>${withOwner ? `<th>${t('Besitzer')}</th><th>${t('Rolle')}</th>` : ''}<th class="num">${t('Mitglieder')}</th><th>${t('Zuletzt geändert')}</th></tr></thead>
      <tbody>${list
        .map(
          p => `<tr>
        <td><a href="/project/${p.id}">${escapeHtml(p.name)}</a>${projectState(p)}</td>
        ${
          withOwner
            ? `<td>${p.owner ? `<a href="${BASE}/users/${p.owner._id}">${escapeHtml(displayName(p.owner))}</a>` : '–'}</td>
        <td>${escapeHtml(ACCESS_LABELS[p.access] ? t(ACCESS_LABELS[p.access]) : p.access)}</td>`
            : ''
        }
        <td class="num">${p.members}</td>
        <td>${date(p.lastUpdated)}</td>
      </tr>`
        )
        .join('')}</tbody></table></div>`
      : `<p class="muted">${t('Keine.')}</p>`

  const projectNames = new Map(projects.map(p => [String(p._id ?? p.id), p.name]))
  const keyRows = keys.length
    ? keys
        .map(
          k => `<tr>
        <td>${escapeHtml(k.name)}</td>
        <td><code>olmcp_${escapeHtml(k.hint)}…</code></td>
        <td>${date(k.createdAt)}</td>
        <td>${k.lastUsedAt ? date(k.lastUsedAt) : t('nie')}</td>
        <td>${escapeHtml(describeScope(k))}${
          k.projectIds?.length
            ? `<div class="small muted">${k.projectIds.map(pid => escapeHtml(projectNames.get(String(pid)) || t('nicht mehr verfügbar'))).join(', ')}</div>`
            : ''
        }<div class="small muted">${
          k.expiresAt ? `${isExpired(k) ? `<span class="err-mark">${t('abgelaufen')}</span>` : t('gültig bis')} ${date(k.expiresAt)}` : t('unbegrenzt')
        }</div></td>
        <td>
          <form method="post" action="${action}/keys/revoke" class="inline" data-confirm="${t('Diesen Schlüssel widerrufen?')}">
            <input type="hidden" name="form_token" value="${token}">
            <input type="hidden" name="id" value="${escapeHtml(k._id)}">
            <button type="submit" class="danger">${t('Widerrufen')}</button>
          </form>
        </td>
      </tr>`
        )
        .join('')
    : `<tr><td colspan="6" class="muted">${t('Keine Schlüssel.')}</td></tr>`

  const adminAction = isSelf
    ? `<div class="action"><p><strong>${t('Admin-Rechte')}</strong><br><span class="muted">${t('Deine eigenen Admin-Rechte kannst du hier nicht entziehen.')}</span></p></div>`
    : `<div class="action">
        <p><strong>${t('Admin-Rechte')}</strong><br><span class="muted">${
          user.isAdmin
            ? t('Das Konto ist Admin: Es kann diese Seiten und „Manage Site“ nutzen und alle Projekte öffnen.')
            : t('Admins können diese Seiten und „Manage Site“ nutzen und alle Projekte öffnen.')
        }</span></p>
        <form method="post" action="${action}/admin" data-confirm="${user.isAdmin ? t('Admin-Rechte entziehen?') : t('Admin-Rechte geben?')}">
          <input type="hidden" name="form_token" value="${token}">
          <input type="hidden" name="value" value="${user.isAdmin ? '0' : '1'}">
          <button type="submit"${user.isAdmin ? ' class="danger"' : ''}>${user.isAdmin ? t('Admin-Rechte entziehen') : t('Zum Admin machen')}</button>
        </form>
      </div>`

  return layout({
    title: displayName(user),
    admin,
    nonce,
    active: 'users',
    body: `
  <p><a href="${BASE}/users">← ${t('Alle Nutzer')}</a></p>
  <h1>${escapeHtml(displayName(user))}${user.isAdmin ? ` <span class="badge admin">${t('Admin')}</span>` : ''}</h1>
  ${message ? `<div class="notice ok">${escapeHtml(message)}</div>` : ''}
  ${error ? `<div class="notice err">${escapeHtml(error)}</div>` : ''}
  ${
    newLink
      ? `<section class="newlink">
    <h2>${t('Link zum Passwortsetzen')}</h2>
    <div class="copy"><code>${escapeHtml(newLink.url)}</code><button type="button" data-copy="${escapeHtml(newLink.url)}">${t('Kopieren')}</button></div>
    <p>${t('Gültig bis {date}, einmal verwendbar. Schick ihn der Person, z. B. per E-Mail. Er wird nur jetzt angezeigt.', { date: date(newLink.expiresAt) })}</p>
  </section>`
      : ''
  }
  <section>
    <dl class="facts">
      <dt>${t('E-Mail')}</dt><dd>${escapeHtml(user.email)}</dd>
      <dt>${t('Status')}</dt><dd><span class="badge ${st.key}">${escapeHtml(t(st.label))}</span></dd>
      <dt>${t('Registriert')}</dt><dd>${date(user.signUpDate)}</dd>
      <dt>${t('Letzter Login')}</dt><dd>${date(user.lastLoggedIn)}${user.lastLoginIp ? ` <span class="muted small">${t('von {ip}', { ip: escapeHtml(user.lastLoginIp) })}</span>` : ''}</dd>
      <dt>${t('Zuletzt aktiv')}</dt><dd>${date(lastSeen(user))}</dd>
      <dt>${t('Logins')}</dt><dd>${user.loginCount || 0}</dd>
      <dt>${t('Offene Links')}</dt><dd>${passwordLink ? t('{n} zum Passwortsetzen, gültig bis {date}', { n: passwordLink.count, date: date(passwordLink.expiresAt) }) : t('keine')}</dd>
      <dt>${t('Konto-ID')}</dt><dd><code>${escapeHtml(user._id)}</code></dd>
    </dl>
  </section>

  <section>
    <h2>${t('Aktionen')}</h2>
    <div class="actions">
      <div class="action">
        <p><strong>${t('Link zum Passwortsetzen')}</strong><br><span class="muted">${
          neverLoggedIn(user)
            ? t('Für eine Einladung, die nicht angekommen oder abgelaufen ist: Der Link öffnet die Aktivierungsseite.')
            : t('Wenn die Person ihr Passwort vergessen hat: Der Link öffnet die Seite zum Zurücksetzen.')
        } ${t('Overleaf verschickt ihn nicht, du gibst ihn selbst weiter. Gültig 7 Tage.')}</span></p>
        <form method="post" action="${action}/password-link">
          <input type="hidden" name="form_token" value="${token}">
          <button type="submit" class="primary">${t('Link erzeugen')}</button>
        </form>
      </div>
      ${adminAction}
      ${
        keys.length
          ? `<div class="action">
        <p><strong>${t('Alle MCP-Schlüssel widerrufen')}</strong><br><span class="muted">${t('KI-Assistenten der Person verlieren sofort den Zugriff.')}</span></p>
        <form method="post" action="${action}/keys/revoke" data-confirm="${escapeHtml(t('Alle {n} Schlüssel widerrufen?', { n: keys.length }))}">
          <input type="hidden" name="form_token" value="${token}">
          <input type="hidden" name="id" value="all">
          <button type="submit" class="danger">${t('Alle widerrufen')}</button>
        </form>
      </div>`
          : ''
      }
    </div>
  </section>

  <section>
    <h2>${t('Eigene Projekte ({n})', { n: owned.length })}</h2>
    ${projectTable(owned, false)}
  </section>

  <section>
    <h2>${t('Geteilte Projekte, in denen das Konto Mitglied ist ({n})', { n: shared.length })}</h2>
    ${projectTable(shared, true)}
  </section>

  <section>
    <h2>${t('MCP-Schlüssel ({n})', { n: keys.length })}</h2>
    <div class="scroll"><table>
      <thead><tr><th>Name</th><th>${t('Erkennung')}</th><th>${t('Erstellt')}</th><th>${t('Zuletzt benutzt')}</th><th>${t('Rechte')}</th><th></th></tr></thead>
      <tbody>${keyRows}</tbody>
    </table></div>
    ${String(user.email).toLowerCase() === config.userEmail ? `<p class="muted small">${t('Dazu kommt der Server-Token aus <code>config/overleaf-mcp.env</code>, der mit diesem Konto arbeitet. Er lässt sich nur dort ändern.')}</p>` : ''}
  </section>
  ${
    usage
      ? `<section>
    <h2>${t('Letzte KI-Aktionen')}</h2>
    ${usageTable(usage, config)}
    <p class="small"><a href="${BASE}/usage?user=${escapeHtml(user._id)}">${t('Alle Aktionen dieses Kontos')}</a></p>
  </section>`
      : ''
  }
  ${
    adminActions.length
      ? `<section>
    <h2>${t('Admin-Aktionen an diesem Konto')}</h2>
    ${adminLogTable(adminActions, config)}
  </section>`
      : ''
  }
  <p class="muted small">${t('Projektlinks öffnen das Projekt in Overleaf; als Admin darfst du auch fremde Projekte öffnen.')}</p>`,
  })
}

// -----------------------------------------------------------------------
// Projects
// -----------------------------------------------------------------------

export function renderProjectsPage({ config, admin, projects, deletedCount, nonce, now = new Date() }) {
  const date = d => escapeHtml(d ? formatDate(d, config) : '–')
  const staleSince = now.getTime() - STALE_DAYS * DAY_MS
  const isStale = p => !p.lastUpdated || new Date(p.lastUpdated).getTime() < staleSince
  const total = projects.reduce((sum, p) => sum + p.size, 0)
  const stored = projects.reduce((sum, p) => sum + p.storedBytes, 0)
  const tiles = [
    tile(projects.length, t('Projekte')),
    tile(projects.filter(p => p.members > 1 || p.linkSharing).length, t('geteilt')),
    tile(projects.filter(isStale).length, t('seit {n} Tagen unverändert', { n: STALE_DAYS })),
    tile(projects.filter(p => p.state === 'trashed').length, t('im Papierkorb')),
    tile(formatBytes(total), t('aktuelle Größe')),
    tile(formatBytes(stored), t('mit Verlauf')),
  ].join('')

  const body = projects.length
    ? projects
        .map(p => {
          const state = PROJECT_STATES[p.state]
          const tags = [p.state, isStale(p) && 'stale', (p.members > 1 || p.linkSharing) && 'shared'].filter(Boolean).join(' ')
          return `<tr data-filter="${escapeHtml(`${p.name} ${p.owner?.email || ''} ${fullName(p.owner)}`.toLowerCase())}" data-tags="${tags}">
        <td data-sort="${escapeHtml(p.name.toLowerCase())}"><div class="name"><a href="/project/${p.id}">${escapeHtml(p.name)}</a></div>
          <div class="small">${t('angelegt {date}', { date: date(p.created) })}</div></td>
        <td data-sort="${escapeHtml((p.owner?.email || '').toLowerCase())}">${
          p.owner ? `<a href="${BASE}/users/${p.ownerId}">${escapeHtml(displayName(p.owner))}</a><div class="email">${escapeHtml(p.owner.email)}</div>` : '–'
        }</td>
        <td data-sort="${p.state}"><span class="badge ${state.cls}">${t(state.label)}</span></td>
        <td class="num" data-sort="${p.members}">${p.members}${p.linkSharing ? `<div class="small">${t('+ Link')}</div>` : ''}</td>
        <td class="num" data-sort="${p.docs + p.files}">${p.docs + p.files}<div class="small">${t(p.files === 1 ? '{docs} Text, {files} Datei' : '{docs} Text, {files} Dateien', { docs: p.docs, files: p.files })}</div></td>
        <td class="num" data-sort="${p.size}">${formatBytes(p.size)}</td>
        <td class="num" data-sort="${p.storedBytes}">${formatBytes(p.storedBytes)}</td>
        <td data-sort="${sortValue(p.lastUpdated)}">${date(p.lastUpdated)}${p.lastUpdatedBy ? `<div class="small">${t('von {name}', { name: escapeHtml(displayName(p.lastUpdatedBy)) })}</div>` : ''}</td>
        <td data-sort="${sortValue(p.lastOpened)}">${date(p.lastOpened)}</td>
      </tr>`
        })
        .join('')
    : `<tr><td colspan="9" class="muted">${t('Keine Projekte.')}</td></tr>`

  return layout({
    title: t('Alle Projekte'),
    admin,
    nonce,
    active: 'projects',
    body: `
  <h1>${t('Alle Projekte')}</h1>
  <div class="tiles">${tiles}</div>
  <section>
    <div class="tools">
      <input type="search" id="filter" placeholder="${t('Projekt, Besitzer oder E-Mail suchen')}" aria-label="${t('Projekt, Besitzer oder E-Mail suchen')}">
      <select id="show" aria-label="${t('Anzeigen')}">
        <option value="all">${t('Alle')}</option>
        <option value="active">${t('Aktiv')}</option>
        <option value="shared">${t('Geteilt')}</option>
        <option value="stale">${t('Seit {n} Tagen unverändert', { n: STALE_DAYS })}</option>
        <option value="archived">${t('Archiviert')}</option>
        <option value="trashed">${t('Im Papierkorb')}</option>
      </select>
      <a class="button" href="${BASE}/projects.csv">${t('CSV herunterladen')}</a>
      <span class="count" id="count" aria-live="polite"></span>
    </div>
    <div class="scroll">
    <table data-sortable data-filter-input="filter" data-show-select="show" data-count="count">
      <thead><tr>
        <th><button type="button">${t('Projekt')}</button></th>
        <th><button type="button">${t('Besitzer')}</button></th>
        <th><button type="button">${t('Status')}</button></th>
        <th class="num"><button type="button">${t('Mitglieder')}</button></th>
        <th class="num"><button type="button">${t('Dateien')}</button></th>
        <th class="num"><button type="button">${t('Größe')}</button></th>
        <th class="num"><button type="button">${t('Mit Verlauf')}</button></th>
        <th aria-sort="descending"><button type="button">${t('Zuletzt geändert')}</button></th>
        <th><button type="button">${t('Zuletzt geöffnet')}</button></th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>
    </div>
    <p class="muted small">${t('„Größe“: aktuelle Texte und Dateien. „Mit Verlauf“: alles, was Overleaf für den Versionsverlauf aufbewahrt, ältere Fassungen von Dateien eingeschlossen. „Status“ bezieht sich auf den Besitzer: Papierkorb und Archiv gelten in Overleaf pro Person. Gelöschte Projekte, die Overleaf noch aufbewahrt: {n}.', { n: deletedCount })}</p>
  </section>`,
  })
}

export function renderProjectsCsv(projects) {
  const iso = d => (d ? new Date(d).toISOString() : '')
  return toCsv([
    ['Projekt', 'Projekt-ID', 'Besitzer', 'Besitzer-E-Mail', 'Status', 'Mitglieder', 'Link-Freigabe', 'Texte', 'Dateien', 'Größe (Bytes)', 'Mit Verlauf (Bytes)', 'Angelegt', 'Zuletzt geändert', 'Zuletzt geändert von', 'Zuletzt geöffnet'].map(h => t(h)),
    ...projects.map(p => [
      p.name,
      p.id,
      fullName(p.owner),
      p.owner?.email || '',
      t(PROJECT_STATES[p.state].label),
      p.members,
      p.linkSharing ? t('ja') : t('nein'),
      p.docs,
      p.files,
      p.size,
      p.storedBytes,
      iso(p.created),
      iso(p.lastUpdated),
      p.lastUpdatedBy?.email || '',
      iso(p.lastOpened),
    ]),
  ])
}

// -----------------------------------------------------------------------
// Usage log
// -----------------------------------------------------------------------

export function renderUsagePage({ config, admin, entries, summary, users, tools, filters, days, nonce }) {
  const userOptions = [...users.values()]
    .sort((a, b) => String(a.email).localeCompare(String(b.email)))
    .map(u => `<option value="${escapeHtml(u._id)}"${String(u._id) === filters.user ? ' selected' : ''}>${escapeHtml(u.email)}</option>`)
    .join('')
  const toolOptions = tools
    .map(tool => `<option value="${escapeHtml(tool)}"${tool === filters.tool ? ' selected' : ''}>${escapeHtml(toolLabel(tool))}</option>`)
    .join('')
  return layout({
    title: t('KI-Nutzung'),
    admin,
    nonce,
    active: 'usage',
    body: `<h1>${t('KI-Nutzung')}</h1>
  <div class="tiles">
    ${tile(summary.calls24h, t('Aufrufe in 24 Stunden'))}
    ${tile(summary.calls7d, t('Aufrufe in 7 Tagen'))}
    ${tile(summary.errors7d, t('davon Fehler'))}
    ${tile(summary.users7d, t('Konten in 7 Tagen'))}
    ${tile(summary.keys7d, t('Schlüssel in 7 Tagen'))}
  </div>
  <section>
    <form method="get" action="${BASE}/usage" class="filters">
      <select name="user" aria-label="${t('Konto')}"><option value="">${t('Alle Konten')}</option>${userOptions}</select>
      <select name="tool" aria-label="${t('Aktion')}"><option value="">${t('Alle Aktionen')}</option>${toolOptions}</select>
      <label><input type="checkbox" name="errors" value="1"${filters.errors ? ' checked' : ''}> ${t('nur Fehler')}</label>
      <button type="submit">${t('Anzeigen')}</button>
      <span class="count">${entries.length === 500 ? t('die neuesten 500') : t('{n} Einträge', { n: entries.length })}</span>
    </form>
    ${usageTable(entries, config, { showUser: true, users })}
    <p class="small muted">${t('Jeder Aufruf eines Werkzeugs über MCP, mit Konto, Schlüssel, Aktion, Projekt und Dateiname. Inhalte von Dateien, Änderungen und Chat-Nachrichten werden nicht gespeichert. Einträge werden nach {days} Tagen gelöscht (<code>USAGE_LOG_DAYS</code>). Jede Person sieht ihre eigenen Einträge auf <code>/mcp/keys</code>.', { days })}</p>
  </section>`,
  })
}

// -----------------------------------------------------------------------
// Router
// -----------------------------------------------------------------------

export function adminRouter({ config, overleaf, keyStore, usageLog = null, adminLog, extraRoutes = [] }) {
  const router = express.Router()
  router.use(express.urlencoded({ extended: false, limit: '10kb' }))
  pageConfig = config

  // Every route needs a logged-in Overleaf admin
  router.use(async (req, res, next) => {
    try {
      const user = await overleafUserFromSession(req, config, overleaf)
      if (!user) {
        if (req.method === 'GET') {
          return res.redirect(302, `/login?redir=${encodeURIComponent(req.originalUrl)}`)
        }
        return res.status(401).send('Not logged in to Overleaf')
      }
      if (!user.isAdmin) {
        return res.status(403).set('Cache-Control', 'no-store').send(t('Nur für Overleaf-Admins.'))
      }
      req.admin = user
      next()
    } catch {
      res.status(502).send('Overleaf is not reachable right now. Try again in a moment.')
    }
  })

  function checkForm(req, res) {
    if (!sameOrigin(req, config) || !formTokenValid(config, req.admin._id, req.body?.form_token)) {
      res.status(403).send(t('Formular abgelaufen oder von einer anderen Seite gesendet. Lade die Seite neu.'))
      return false
    }
    return true
  }

  async function loadUserRows() {
    const users = await overleaf.listAllUsers()
    const [keyStats, links] = await Promise.all([
      keyStore.statsByUser(),
      overleaf.openPasswordLinks(users.map(u => u._id.toString())),
    ])
    return userRows(users, keyStats, links)
  }

  router.get('/', (req, res) => res.redirect(302, `${BASE}/users`))

  // Pages from other modules, behind the same login and form checks
  for (const add of extraRoutes) add(router, { checkForm })

  router.get('/users', async (req, res) => {
    const nonce = randomBytes(16).toString('base64')
    const rows = await loadUserRows()
    sendPage(res, renderUsersPage({ config, admin: req.admin, rows, nonce }), nonce)
  })

  router.get('/users.csv', async (req, res) => {
    sendCsv(res, 'overleaf-nutzer', renderUsersCsv(await loadUserRows()))
  })

  async function showUser(req, res, extra = {}) {
    const user = await overleaf.getUserDetails(req.params.id)
    if (!user) return res.status(404).send(t('Konto nicht gefunden.'))
    const id = user._id.toString()
    const [projects, keys, links, usage, adminActions] = await Promise.all([
      overleaf.listProjectsOfUser(user._id),
      keyStore.list(user._id),
      overleaf.openPasswordLinks([id]),
      usageLog?.enabled ? usageLog.list({ userId: user._id, limit: 20 }) : null,
      adminLog.enabled ? adminLog.list({ targetId: user._id, limit: 20 }) : [],
    ])
    const nonce = randomBytes(16).toString('base64')
    const html = renderUserPage({
      config,
      admin: req.admin,
      user,
      projects,
      keys,
      usage,
      adminActions,
      passwordLink: links.get(id) || null,
      nonce,
      ...extra,
    })
    sendPage(res, html, nonce, extra.status)
  }

  router.get('/users/:id', async (req, res) => {
    await showUser(req, res, { message: DONE_MESSAGES[req.query.done] && t(DONE_MESSAGES[req.query.done]) })
  })

  router.post('/users/:id/admin', async (req, res) => {
    if (!checkForm(req, res)) return
    const user = await overleaf.getUserDetails(req.params.id)
    if (!user) return res.status(404).send(t('Konto nicht gefunden.'))
    if (String(user._id) === String(req.admin._id)) {
      return showUser(req, res, { error: t('Deine eigenen Admin-Rechte kannst du nicht entziehen.'), status: 400 })
    }
    const value = req.body.value === '1'
    await overleaf.setAdmin(user._id, value)
    await adminLog.record({ admin: req.admin, action: value ? 'admin-granted' : 'admin-removed', target: user })
    res.redirect(303, `${BASE}/users/${user._id}?done=${value ? 'admin-on' : 'admin-off'}`)
  })

  router.post('/users/:id/keys/revoke', async (req, res) => {
    if (!checkForm(req, res)) return
    const user = await overleaf.getUserDetails(req.params.id)
    if (!user) return res.status(404).send(t('Konto nicht gefunden.'))
    if (req.body.id === 'all') {
      const count = await keyStore.revokeAll(user._id)
      await adminLog.record({ admin: req.admin, action: 'keys-revoked', target: user, detail: String(count) })
      return res.redirect(303, `${BASE}/users/${user._id}?done=keys-revoked`)
    }
    if (!ObjectId.isValid(String(req.body.id))) return res.status(400).send(t('Ungültiger Schlüssel.'))
    const key = (await keyStore.list(user._id)).find(k => String(k._id) === String(req.body.id))
    if (key && (await keyStore.revoke(user._id, req.body.id))) {
      await adminLog.record({ admin: req.admin, action: 'key-revoked', target: user, detail: `${key.name} (olmcp_${key.hint}…)` })
    }
    res.redirect(303, `${BASE}/users/${user._id}?done=key-revoked`)
  })

  router.post('/users/:id/password-link', async (req, res) => {
    if (!checkForm(req, res)) return
    const user = await overleaf.getUserDetails(req.params.id)
    if (!user) return res.status(404).send(t('Konto nicht gefunden.'))
    const newLink = await overleaf.createPasswordLink(user, baseUrl(req, config))
    await adminLog.record({ admin: req.admin, action: 'password-link', target: user })
    await showUser(req, res, { newLink })
  })

  async function loadProjects() {
    const [projects, deletedCount] = await Promise.all([
      overleaf.listAllProjects(),
      overleaf.countDeletedProjects(),
    ])
    projects.sort((a, b) => new Date(b.lastUpdated || 0) - new Date(a.lastUpdated || 0))
    return { projects, deletedCount }
  }

  router.get('/usage', async (req, res) => {
    const nonce = randomBytes(16).toString('base64')
    if (!usageLog?.enabled) {
      const html = layout({
        title: t('KI-Nutzung'),
        admin: req.admin,
        nonce,
        active: 'usage',
        body: `<h1>${t('KI-Nutzung')}</h1><section><p>${t('Das Protokoll ist abgeschaltet (<code>USAGE_LOG_DAYS=0</code>).')}</p></section>`,
      })
      return sendPage(res, html, nonce)
    }
    const filters = {
      user: ObjectId.isValid(String(req.query.user || '')) ? String(req.query.user) : '',
      tool: /^[a-z_]{1,40}$/.test(String(req.query.tool || '')) ? String(req.query.tool) : '',
      errors: req.query.errors === '1',
    }
    const [entries, summary, allUsers, tools] = await Promise.all([
      usageLog.list({ userId: filters.user || undefined, tool: filters.tool || undefined, errorsOnly: filters.errors, limit: 500 }),
      usageLog.summary(),
      overleaf.listAllUsers(),
      usageLog.entries.distinct('tool'),
    ])
    const users = new Map(allUsers.map(u => [String(u._id), u]))
    const html = renderUsagePage({
      config,
      admin: req.admin,
      entries,
      summary,
      users,
      tools: tools.sort(),
      filters,
      days: usageLog.days,
      nonce,
    })
    sendPage(res, html, nonce)
  })

  router.get('/projects', async (req, res) => {
    const nonce = randomBytes(16).toString('base64')
    const { projects, deletedCount } = await loadProjects()
    sendPage(res, renderProjectsPage({ config, admin: req.admin, projects, deletedCount, nonce }), nonce)
  })

  router.get('/projects.csv', async (req, res) => {
    const { projects } = await loadProjects()
    sendCsv(res, 'overleaf-projekte', renderProjectsCsv(projects))
  })

  return router
}
