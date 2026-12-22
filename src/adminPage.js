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
import { DEFAULT_SOURCE_URL, sourceFooter } from './source.js'
import { describeScope, isExpired } from './keys.js'

export const BASE = '/mcp/admin'
const ACTIVE_DAYS = 30
const STALE_DAYS = 365
const DAY_MS = 24 * 60 * 60 * 1000

// Extra pages (status, backups) register here so the menu shows them
const extraNav = []
let footerUrl = DEFAULT_SOURCE_URL
export function addAdminNavItem(item) {
  extraNav.push(item)
}

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

function fullName(u) {
  return [u?.first_name, u?.last_name].filter(Boolean).join(' ')
}

function displayName(u) {
  return fullName(u) || u?.email || 'gelöschtes Konto'
}

/** Last sign of life: lastActive (newer Overleaf versions) or the last login. */
function lastSeen(u) {
  const dates = [u.lastActive, u.lastLoggedIn].filter(Boolean).map(d => new Date(d))
  return dates.length ? new Date(Math.max(...dates)) : null
}

function status(u) {
  return neverLoggedIn(u)
    ? { key: 'never', label: 'Noch nie angemeldet' }
    : { key: 'active', label: 'Aktiv' }
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** i
  return `${value.toLocaleString('de-DE', { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`
}

function sortValue(date) {
  return date ? new Date(date).toISOString() : ''
}

const ACCESS_LABELS = {
  owner: 'Besitzer',
  readAndWrite: 'Bearbeiten',
  review: 'Überprüfen',
  readOnly: 'Lesen',
}

const PROJECT_STATES = {
  active: { label: 'Aktiv', cls: 'active' },
  archived: { label: 'Archiviert', cls: 'muted' },
  trashed: { label: 'Im Papierkorb', cls: 'warn' },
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
  :root { --green: #138a07; --green-dark: #0b6a03; --red: #b42318; --amber: #8a5a00; --text: #1b222c; --muted: #5d6879; --line: #d9dde3; --bg: #f4f5f6; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); background: var(--bg); }
  header { background: #1b222c; color: #fff; padding: 12px 24px; display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
  header a { color: #fff; }
  header nav { display: flex; gap: 4px; flex-wrap: wrap; }
  header nav a { text-decoration: none; padding: 4px 10px; border-radius: 6px; }
  header nav a[aria-current=page] { background: rgba(255,255,255,.16); }
  main { max-width: 1240px; margin: 0 auto; padding: 24px; }
  footer.source { max-width: 1240px; margin: 0 auto; padding: 0 24px 24px; color: #5d6879; font-size: 13px; }
  footer.source a { color: inherit; }
  section { background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 20px 24px; margin-bottom: 20px; }
  h1 { font-size: 26px; margin: 0 0 16px; }
  h2 { font-size: 18px; margin: 0 0 12px; }
  a { color: #0b5cad; }
  .muted, .small { color: var(--muted); }
  .small { font-size: 12px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .tile { background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; }
  .tile .value { font-size: 28px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .tile .label { color: var(--muted); font-size: 13px; }
  .tools { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 14px; }
  input[type=search], select, .button, button { font: inherit; padding: 7px 12px; border: 1px solid var(--line); border-radius: 6px; background: #fff; color: var(--text); }
  input[type=search] { flex: 1; min-width: 220px; }
  .button { text-decoration: none; display: inline-block; }
  button { cursor: pointer; }
  button.primary { background: var(--green); border-color: var(--green); color: #fff; }
  button.primary:hover { background: var(--green-dark); }
  button.danger { color: var(--red); border-color: #f1b0aa; }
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
  tbody tr:hover { background: #fafbfc; }
  .name { font-weight: 600; }
  .email { color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
  .badge { display: inline-block; font-size: 12px; padding: 1px 8px; border-radius: 10px; border: 1px solid; white-space: nowrap; font-weight: 500; }
  .badge.active { color: var(--green); border-color: #b7e1b1; background: #f3fbf2; }
  .badge.never, .badge.warn { color: var(--amber); border-color: #f0d9a8; background: #fff8e6; }
  .badge.muted { color: var(--muted); border-color: var(--line); background: #f4f5f6; }
  .badge.admin { color: #fff; background: #1b222c; border-color: #1b222c; }
  .badge.err { color: var(--red); border-color: #f1b0aa; background: #fdecea; }
  .ok-mark { color: var(--green); font-weight: 600; }
  .err-mark { color: var(--red); font-weight: 600; }
  tr.failed { background: #fff8f7; }
  form.filters { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 14px; }
  dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: 6px 20px; margin: 0; }
  dl.facts dt { color: var(--muted); }
  dl.facts dd { margin: 0; }
  .notice { padding: 10px 14px; border-radius: 6px; margin-bottom: 20px; }
  .notice.ok { background: #e7f6e5; border: 1px solid #b7e1b1; }
  .notice.err { background: #fdecea; border: 1px solid #f1b0aa; }
  .notice.warn { background: #fff8e6; border: 1px solid #f0d9a8; }
  .notice ul { margin: 4px 0 0; padding-left: 20px; }
  meter { width: 100%; min-width: 120px; }
  .mt { margin-top: 14px; }
  pre { background: #eef0f2; padding: 10px 12px; border-radius: 4px; overflow-x: auto; font-size: 13px; }
  .newlink { border: 2px solid var(--green); background: #f3fbf2; }
  .copy { display: flex; gap: 8px; align-items: stretch; margin: 8px 0; }
  .copy code { flex: 1; padding: 8px 10px; display: block; background: #eef0f2; border-radius: 4px; word-break: break-all; font-size: 13px; }
  .actions { display: flex; flex-direction: column; gap: 16px; }
  .action { display: flex; gap: 16px; align-items: center; justify-content: space-between; flex-wrap: wrap; border-top: 1px solid var(--line); padding-top: 16px; }
  .action:first-child { border-top: 0; padding-top: 0; }
  .action p { margin: 0; max-width: 720px; }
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
        if (count) count.textContent = visible + ' von ' + rows.length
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
          button.textContent = 'Kopiert'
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
  const nav = [
    { key: 'users', href: `${BASE}/users`, label: 'Nutzer' },
    { key: 'projects', href: `${BASE}/projects`, label: 'Projekte' },
    { key: 'usage', href: `${BASE}/usage`, label: 'KI-Nutzung' },
    ...extraNav,
  ]
    .map(
      item =>
        `<a href="${item.href}"${item.key === active ? ' aria-current="page"' : ''}>${escapeHtml(item.label)}</a>`
    )
    .join('')
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} · Overleaf-Verwaltung</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<header>
  <strong>Overleaf · Verwaltung</strong>
  <nav aria-label="Verwaltung">${nav}</nav>
  <span>${escapeHtml(displayName(admin))} · <a href="/admin">Manage Site</a> · <a href="/admin/register">Nutzer registrieren</a> · <a href="/project">Zurück zu Overleaf</a></span>
</header>
<main>
${body}
</main>
${sourceFooter(footerUrl)}
<script nonce="${nonce}">${TABLE_SCRIPT}</script>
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
      mcpKeys: keys.count,
      mcpLastUsedAt: keys.lastUsedAt ? new Date(keys.lastUsedAt) : null,
    }
  })
}

export function renderUsersPage({ config, admin, rows, nonce, now = new Date() }) {
  const activeSince = now.getTime() - ACTIVE_DAYS * DAY_MS
  const date = d => escapeHtml(d ? formatDate(d, config) : '–')
  const tiles = [
    tile(rows.length, 'Konten'),
    tile(rows.filter(r => r.lastSeen && r.lastSeen.getTime() >= activeSince).length, `aktiv in ${ACTIVE_DAYS} Tagen`),
    tile(rows.filter(r => r.status.key === 'never').length, 'noch nie angemeldet'),
    tile(rows.filter(r => r.isAdmin).length, 'Admins'),
    tile(rows.filter(r => r.mcpKeys > 0).length, 'mit MCP-Schlüssel'),
  ].join('')

  const body = rows.length
    ? rows
        .map(r => {
          const tags = [r.status.key, r.isAdmin && 'admin', r.mcpKeys > 0 && 'mcp'].filter(Boolean).join(' ')
          const link = r.passwordLink
            ? `<div class="small">Link zum Passwortsetzen bis ${date(r.passwordLink.expiresAt)}</div>`
            : ''
          return `<tr data-filter="${escapeHtml(`${r.name} ${r.email}`.toLowerCase())}" data-tags="${tags}">
        <td data-sort="${escapeHtml((r.name || r.email).toLowerCase())}">
          <div class="name"><a href="${BASE}/users/${r.id}">${escapeHtml(r.name || r.email)}</a>${r.isAdmin ? ' <span class="badge admin">Admin</span>' : ''}</div>
          <div class="email">${escapeHtml(r.email)}</div>
        </td>
        <td data-sort="${r.status.key}"><span class="badge ${r.status.key}">${escapeHtml(r.status.label)}</span>${link}</td>
        <td data-sort="${sortValue(r.signUpDate)}">${date(r.signUpDate)}</td>
        <td data-sort="${sortValue(r.lastSeen)}">${date(r.lastSeen)}</td>
        <td data-sort="${r.loginCount}" class="num">${r.loginCount}</td>
        <td data-sort="${r.projectCount}" class="num">${r.projectCount}</td>
        <td data-sort="${r.mcpKeys}" class="num">${r.mcpKeys ? `${r.mcpKeys}<div class="small">${r.mcpLastUsedAt ? date(r.mcpLastUsedAt) : 'nie benutzt'}</div>` : '–'}</td>
      </tr>`
        })
        .join('')
    : '<tr><td colspan="7" class="muted">Keine Nutzer.</td></tr>'

  return layout({
    title: 'Alle Nutzer',
    admin,
    nonce,
    active: 'users',
    body: `
  <h1>Alle Nutzer</h1>
  <div class="tiles">${tiles}</div>
  <section>
    <div class="tools">
      <input type="search" id="filter" placeholder="Name oder E-Mail suchen" aria-label="Name oder E-Mail suchen">
      <select id="show" aria-label="Anzeigen">
        <option value="all">Alle</option>
        <option value="active">Aktiv</option>
        <option value="never">Noch nie angemeldet</option>
        <option value="admin">Admins</option>
        <option value="mcp">Mit MCP-Schlüssel</option>
      </select>
      <a class="button" href="${BASE}/users.csv">CSV herunterladen</a>
      <span class="count" id="count" aria-live="polite"></span>
    </div>
    <div class="scroll">
    <table data-sortable data-filter-input="filter" data-show-select="show" data-count="count">
      <thead><tr>
        <th><button type="button">Name / E-Mail</button></th>
        <th><button type="button">Status</button></th>
        <th aria-sort="descending"><button type="button">Registriert</button></th>
        <th><button type="button">Zuletzt aktiv</button></th>
        <th class="num"><button type="button">Logins</button></th>
        <th class="num"><button type="button">Projekte</button></th>
        <th class="num"><button type="button">MCP-Schlüssel</button></th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>
    </div>
    <p class="muted small">„Projekte“ zählt die Projekte, die der Person gehören. „Zuletzt aktiv“ ist der letzte Login
    oder, bei neueren Overleaf-Versionen, die letzte Aktivität. „Noch nie angemeldet“: Das Konto wurde angelegt,
    z. B. über „Nutzer registrieren“, aber noch nie benutzt. Ein Klick auf den Namen öffnet Details und Aktionen.</p>
  </section>`,
  })
}

export function renderUsersCsv(rows) {
  const iso = d => (d ? d.toISOString() : '')
  return toCsv([
    ['Name', 'E-Mail', 'Admin', 'Status', 'Registriert', 'Zuletzt aktiv', 'Logins', 'Projekte', 'MCP-Schlüssel', 'MCP zuletzt benutzt'],
    ...rows.map(r => [
      r.name,
      r.email,
      r.isAdmin ? 'ja' : 'nein',
      r.status.label,
      iso(r.signUpDate),
      iso(r.lastSeen),
      r.loginCount,
      r.projectCount,
      r.mcpKeys,
      iso(r.mcpLastUsedAt),
    ]),
  ])
}

const DONE_MESSAGES = {
  'admin-on': 'Das Konto hat jetzt Admin-Rechte.',
  'admin-off': 'Die Admin-Rechte wurden entzogen.',
  'key-revoked': 'Der Schlüssel wurde widerrufen.',
  'keys-revoked': 'Alle Schlüssel wurden widerrufen.',
}

export function renderUserPage({ config, admin, user, projects, keys, usage = null, passwordLink, newLink, message, error, nonce }) {
  const date = d => escapeHtml(d ? formatDate(d, config) : '–')
  const token = formToken(config, admin._id)
  const isSelf = String(user._id) === String(admin._id)
  const st = status(user)
  const owned = projects.filter(p => p.access === 'owner')
  const shared = projects.filter(p => p.access !== 'owner')
  const action = `${BASE}/users/${user._id}`
  const projectState = p =>
    p.trashed ? ' <span class="badge warn">Papierkorb</span>' : p.archived ? ' <span class="badge muted">Archiviert</span>' : ''

  const projectTable = (list, withOwner) =>
    list.length
      ? `<div class="scroll"><table>
      <thead><tr><th>Projekt</th>${withOwner ? '<th>Besitzer</th><th>Rolle</th>' : ''}<th class="num">Mitglieder</th><th>Zuletzt geändert</th></tr></thead>
      <tbody>${list
        .map(
          p => `<tr>
        <td><a href="/project/${p.id}">${escapeHtml(p.name)}</a>${projectState(p)}</td>
        ${
          withOwner
            ? `<td>${p.owner ? `<a href="${BASE}/users/${p.owner._id}">${escapeHtml(displayName(p.owner))}</a>` : '–'}</td>
        <td>${escapeHtml(ACCESS_LABELS[p.access] || p.access)}</td>`
            : ''
        }
        <td class="num">${p.members}</td>
        <td>${date(p.lastUpdated)}</td>
      </tr>`
        )
        .join('')}</tbody></table></div>`
      : '<p class="muted">Keine.</p>'

  const projectNames = new Map(projects.map(p => [String(p._id ?? p.id), p.name]))
  const keyRows = keys.length
    ? keys
        .map(
          k => `<tr>
        <td>${escapeHtml(k.name)}</td>
        <td><code>olmcp_${escapeHtml(k.hint)}…</code></td>
        <td>${date(k.createdAt)}</td>
        <td>${k.lastUsedAt ? date(k.lastUsedAt) : 'nie'}</td>
        <td>${escapeHtml(describeScope(k))}${
          k.projectIds?.length
            ? `<div class="small muted">${k.projectIds.map(pid => escapeHtml(projectNames.get(String(pid)) || 'nicht mehr verfügbar')).join(', ')}</div>`
            : ''
        }<div class="small muted">${
          k.expiresAt ? `${isExpired(k) ? '<span class="err-mark">abgelaufen</span>' : 'gültig bis'} ${date(k.expiresAt)}` : 'unbegrenzt'
        }</div></td>
        <td>
          <form method="post" action="${action}/keys/revoke" class="inline" data-confirm="Diesen Schlüssel widerrufen?">
            <input type="hidden" name="form_token" value="${token}">
            <input type="hidden" name="id" value="${escapeHtml(k._id)}">
            <button type="submit" class="danger">Widerrufen</button>
          </form>
        </td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="muted">Keine Schlüssel.</td></tr>'

  const adminAction = isSelf
    ? `<div class="action"><p><strong>Admin-Rechte</strong><br><span class="muted">Deine eigenen Admin-Rechte kannst du hier nicht entziehen.</span></p></div>`
    : `<div class="action">
        <p><strong>Admin-Rechte</strong><br><span class="muted">${
          user.isAdmin
            ? 'Das Konto ist Admin: Es kann diese Seiten und „Manage Site“ nutzen und alle Projekte öffnen.'
            : 'Admins können diese Seiten und „Manage Site“ nutzen und alle Projekte öffnen.'
        }</span></p>
        <form method="post" action="${action}/admin" data-confirm="${user.isAdmin ? 'Admin-Rechte entziehen?' : 'Admin-Rechte geben?'}">
          <input type="hidden" name="form_token" value="${token}">
          <input type="hidden" name="value" value="${user.isAdmin ? '0' : '1'}">
          <button type="submit"${user.isAdmin ? ' class="danger"' : ''}>${user.isAdmin ? 'Admin-Rechte entziehen' : 'Zum Admin machen'}</button>
        </form>
      </div>`

  return layout({
    title: displayName(user),
    admin,
    nonce,
    active: 'users',
    body: `
  <p><a href="${BASE}/users">← Alle Nutzer</a></p>
  <h1>${escapeHtml(displayName(user))}${user.isAdmin ? ' <span class="badge admin">Admin</span>' : ''}</h1>
  ${message ? `<div class="notice ok">${escapeHtml(message)}</div>` : ''}
  ${error ? `<div class="notice err">${escapeHtml(error)}</div>` : ''}
  ${
    newLink
      ? `<section class="newlink">
    <h2>Link zum Passwortsetzen</h2>
    <div class="copy"><code>${escapeHtml(newLink.url)}</code><button type="button" data-copy="${escapeHtml(newLink.url)}">Kopieren</button></div>
    <p>Gültig bis ${date(newLink.expiresAt)}, einmal verwendbar. Schick ihn der Person, z. B. per E-Mail.
    Er wird nur jetzt angezeigt.</p>
  </section>`
      : ''
  }
  <section>
    <dl class="facts">
      <dt>E-Mail</dt><dd>${escapeHtml(user.email)}</dd>
      <dt>Status</dt><dd><span class="badge ${st.key}">${escapeHtml(st.label)}</span></dd>
      <dt>Registriert</dt><dd>${date(user.signUpDate)}</dd>
      <dt>Letzter Login</dt><dd>${date(user.lastLoggedIn)}${user.lastLoginIp ? ` <span class="muted small">von ${escapeHtml(user.lastLoginIp)}</span>` : ''}</dd>
      <dt>Zuletzt aktiv</dt><dd>${date(lastSeen(user))}</dd>
      <dt>Logins</dt><dd>${user.loginCount || 0}</dd>
      <dt>Offene Links</dt><dd>${passwordLink ? `${passwordLink.count} zum Passwortsetzen, gültig bis ${date(passwordLink.expiresAt)}` : 'keine'}</dd>
      <dt>Konto-ID</dt><dd><code>${escapeHtml(user._id)}</code></dd>
    </dl>
  </section>

  <section>
    <h2>Aktionen</h2>
    <div class="actions">
      <div class="action">
        <p><strong>Link zum Passwortsetzen</strong><br><span class="muted">${
          neverLoggedIn(user)
            ? 'Für eine Einladung, die nicht angekommen oder abgelaufen ist: Der Link öffnet die Aktivierungsseite.'
            : 'Wenn die Person ihr Passwort vergessen hat: Der Link öffnet die Seite zum Zurücksetzen.'
        } Overleaf verschickt ihn nicht, du gibst ihn selbst weiter. Gültig 7 Tage.</span></p>
        <form method="post" action="${action}/password-link">
          <input type="hidden" name="form_token" value="${token}">
          <button type="submit" class="primary">Link erzeugen</button>
        </form>
      </div>
      ${adminAction}
      ${
        keys.length
          ? `<div class="action">
        <p><strong>Alle MCP-Schlüssel widerrufen</strong><br><span class="muted">KI-Assistenten der Person verlieren sofort den Zugriff.</span></p>
        <form method="post" action="${action}/keys/revoke" data-confirm="Alle ${keys.length} Schlüssel widerrufen?">
          <input type="hidden" name="form_token" value="${token}">
          <input type="hidden" name="id" value="all">
          <button type="submit" class="danger">Alle widerrufen</button>
        </form>
      </div>`
          : ''
      }
    </div>
  </section>

  <section>
    <h2>Eigene Projekte (${owned.length})</h2>
    ${projectTable(owned, false)}
  </section>

  <section>
    <h2>Geteilte Projekte, in denen das Konto Mitglied ist (${shared.length})</h2>
    ${projectTable(shared, true)}
  </section>

  <section>
    <h2>MCP-Schlüssel (${keys.length})</h2>
    <div class="scroll"><table>
      <thead><tr><th>Name</th><th>Erkennung</th><th>Erstellt</th><th>Zuletzt benutzt</th><th>Rechte</th><th></th></tr></thead>
      <tbody>${keyRows}</tbody>
    </table></div>
    ${String(user.email).toLowerCase() === config.userEmail ? '<p class="muted small">Dazu kommt der Server-Token aus <code>config/overleaf-mcp.env</code>, der mit diesem Konto arbeitet. Er lässt sich nur dort ändern.</p>' : ''}
  </section>
  ${
    usage
      ? `<section>
    <h2>Letzte KI-Aktionen</h2>
    ${usageTable(usage, config)}
    <p class="small"><a href="${BASE}/usage?user=${escapeHtml(user._id)}">Alle Aktionen dieses Kontos</a></p>
  </section>`
      : ''
  }
  <p class="muted small">Projektlinks öffnen das Projekt in Overleaf; als Admin darfst du auch fremde Projekte öffnen.</p>`,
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
    tile(projects.length, 'Projekte'),
    tile(projects.filter(p => p.members > 1 || p.linkSharing).length, 'geteilt'),
    tile(projects.filter(isStale).length, `seit ${STALE_DAYS} Tagen unverändert`),
    tile(projects.filter(p => p.state === 'trashed').length, 'im Papierkorb'),
    tile(formatBytes(total), 'aktuelle Größe'),
    tile(formatBytes(stored), 'mit Verlauf'),
  ].join('')

  const body = projects.length
    ? projects
        .map(p => {
          const state = PROJECT_STATES[p.state]
          const tags = [p.state, isStale(p) && 'stale', (p.members > 1 || p.linkSharing) && 'shared'].filter(Boolean).join(' ')
          return `<tr data-filter="${escapeHtml(`${p.name} ${p.owner?.email || ''} ${fullName(p.owner)}`.toLowerCase())}" data-tags="${tags}">
        <td data-sort="${escapeHtml(p.name.toLowerCase())}"><div class="name"><a href="/project/${p.id}">${escapeHtml(p.name)}</a></div>
          <div class="small">angelegt ${date(p.created)}</div></td>
        <td data-sort="${escapeHtml((p.owner?.email || '').toLowerCase())}">${
          p.owner ? `<a href="${BASE}/users/${p.ownerId}">${escapeHtml(displayName(p.owner))}</a><div class="email">${escapeHtml(p.owner.email)}</div>` : '–'
        }</td>
        <td data-sort="${p.state}"><span class="badge ${state.cls}">${state.label}</span></td>
        <td class="num" data-sort="${p.members}">${p.members}${p.linkSharing ? '<div class="small">+ Link</div>' : ''}</td>
        <td class="num" data-sort="${p.docs + p.files}">${p.docs + p.files}<div class="small">${p.docs} Text, ${p.files} Datei${p.files === 1 ? '' : 'en'}</div></td>
        <td class="num" data-sort="${p.size}">${formatBytes(p.size)}</td>
        <td class="num" data-sort="${p.storedBytes}">${formatBytes(p.storedBytes)}</td>
        <td data-sort="${sortValue(p.lastUpdated)}">${date(p.lastUpdated)}${p.lastUpdatedBy ? `<div class="small">von ${escapeHtml(displayName(p.lastUpdatedBy))}</div>` : ''}</td>
        <td data-sort="${sortValue(p.lastOpened)}">${date(p.lastOpened)}</td>
      </tr>`
        })
        .join('')
    : '<tr><td colspan="9" class="muted">Keine Projekte.</td></tr>'

  return layout({
    title: 'Alle Projekte',
    admin,
    nonce,
    active: 'projects',
    body: `
  <h1>Alle Projekte</h1>
  <div class="tiles">${tiles}</div>
  <section>
    <div class="tools">
      <input type="search" id="filter" placeholder="Projekt, Besitzer oder E-Mail suchen" aria-label="Projekt, Besitzer oder E-Mail suchen">
      <select id="show" aria-label="Anzeigen">
        <option value="all">Alle</option>
        <option value="active">Aktiv</option>
        <option value="shared">Geteilt</option>
        <option value="stale">Seit ${STALE_DAYS} Tagen unverändert</option>
        <option value="archived">Archiviert</option>
        <option value="trashed">Im Papierkorb</option>
      </select>
      <a class="button" href="${BASE}/projects.csv">CSV herunterladen</a>
      <span class="count" id="count" aria-live="polite"></span>
    </div>
    <div class="scroll">
    <table data-sortable data-filter-input="filter" data-show-select="show" data-count="count">
      <thead><tr>
        <th><button type="button">Projekt</button></th>
        <th><button type="button">Besitzer</button></th>
        <th><button type="button">Status</button></th>
        <th class="num"><button type="button">Mitglieder</button></th>
        <th class="num"><button type="button">Dateien</button></th>
        <th class="num"><button type="button">Größe</button></th>
        <th class="num"><button type="button">Mit Verlauf</button></th>
        <th aria-sort="descending"><button type="button">Zuletzt geändert</button></th>
        <th><button type="button">Zuletzt geöffnet</button></th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>
    </div>
    <p class="muted small">„Größe“: aktuelle Texte und Dateien. „Mit Verlauf“: alles, was Overleaf für den Versionsverlauf
    aufbewahrt, ältere Fassungen von Dateien eingeschlossen. „Status“ bezieht sich auf den Besitzer: Papierkorb und
    Archiv gelten in Overleaf pro Person. Gelöschte Projekte, die Overleaf noch aufbewahrt: ${deletedCount}.</p>
  </section>`,
  })
}

export function renderProjectsCsv(projects) {
  const iso = d => (d ? new Date(d).toISOString() : '')
  return toCsv([
    ['Projekt', 'Projekt-ID', 'Besitzer', 'Besitzer-E-Mail', 'Status', 'Mitglieder', 'Link-Freigabe', 'Texte', 'Dateien', 'Größe (Bytes)', 'Mit Verlauf (Bytes)', 'Angelegt', 'Zuletzt geändert', 'Zuletzt geändert von', 'Zuletzt geöffnet'],
    ...projects.map(p => [
      p.name,
      p.id,
      fullName(p.owner),
      p.owner?.email || '',
      PROJECT_STATES[p.state].label,
      p.members,
      p.linkSharing ? 'ja' : 'nein',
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
    .map(t => `<option value="${escapeHtml(t)}"${t === filters.tool ? ' selected' : ''}>${escapeHtml(toolLabel(t))}</option>`)
    .join('')
  return layout({
    title: 'KI-Nutzung',
    admin,
    nonce,
    active: 'usage',
    body: `<h1>KI-Nutzung</h1>
  <div class="tiles">
    ${tile(summary.calls24h, 'Aufrufe in 24 Stunden')}
    ${tile(summary.calls7d, 'Aufrufe in 7 Tagen')}
    ${tile(summary.errors7d, 'davon Fehler')}
    ${tile(summary.users7d, 'Konten in 7 Tagen')}
    ${tile(summary.keys7d, 'Schlüssel in 7 Tagen')}
  </div>
  <section>
    <form method="get" action="${BASE}/usage" class="filters">
      <select name="user" aria-label="Konto"><option value="">Alle Konten</option>${userOptions}</select>
      <select name="tool" aria-label="Aktion"><option value="">Alle Aktionen</option>${toolOptions}</select>
      <label><input type="checkbox" name="errors" value="1"${filters.errors ? ' checked' : ''}> nur Fehler</label>
      <button type="submit">Anzeigen</button>
      <span class="count">${entries.length === 500 ? 'die neuesten 500' : `${entries.length} Einträge`}</span>
    </form>
    ${usageTable(entries, config, { showUser: true, users })}
    <p class="small muted">Jeder Aufruf eines Werkzeugs über MCP, mit Konto, Schlüssel, Aktion, Projekt und Dateiname.
    Inhalte von Dateien, Änderungen und Chat-Nachrichten werden nicht gespeichert. Einträge werden nach ${days} Tagen
    gelöscht (<code>USAGE_LOG_DAYS</code>). Jede Person sieht ihre eigenen Einträge auf <code>/mcp/keys</code>.</p>
  </section>`,
  })
}

// -----------------------------------------------------------------------
// Router
// -----------------------------------------------------------------------

export function adminRouter({ config, overleaf, keyStore, usageLog = null, extraRoutes = [] }) {
  const router = express.Router()
  router.use(express.urlencoded({ extended: false, limit: '10kb' }))
  footerUrl = config.sourceUrl || DEFAULT_SOURCE_URL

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
        return res.status(403).set('Cache-Control', 'no-store').send('Nur für Overleaf-Admins.')
      }
      req.admin = user
      next()
    } catch {
      res.status(502).send('Overleaf is not reachable right now. Try again in a moment.')
    }
  })

  function checkForm(req, res) {
    if (!sameOrigin(req, config) || !formTokenValid(config, req.admin._id, req.body?.form_token)) {
      res.status(403).send('Formular abgelaufen oder von einer anderen Seite gesendet. Lade die Seite neu.')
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
    if (!user) return res.status(404).send('Konto nicht gefunden.')
    const id = user._id.toString()
    const [projects, keys, links, usage] = await Promise.all([
      overleaf.listProjectsOfUser(user._id),
      keyStore.list(user._id),
      overleaf.openPasswordLinks([id]),
      usageLog?.enabled ? usageLog.list({ userId: user._id, limit: 20 }) : null,
    ])
    const nonce = randomBytes(16).toString('base64')
    const html = renderUserPage({
      config,
      admin: req.admin,
      user,
      projects,
      keys,
      usage,
      passwordLink: links.get(id) || null,
      nonce,
      ...extra,
    })
    sendPage(res, html, nonce, extra.status)
  }

  router.get('/users/:id', async (req, res) => {
    await showUser(req, res, { message: DONE_MESSAGES[req.query.done] })
  })

  router.post('/users/:id/admin', async (req, res) => {
    if (!checkForm(req, res)) return
    const user = await overleaf.getUserDetails(req.params.id)
    if (!user) return res.status(404).send('Konto nicht gefunden.')
    if (String(user._id) === String(req.admin._id)) {
      return showUser(req, res, { error: 'Deine eigenen Admin-Rechte kannst du nicht entziehen.', status: 400 })
    }
    const value = req.body.value === '1'
    await overleaf.setAdmin(user._id, value)
    console.log(`Admin ${req.admin.email} ${value ? 'granted' : 'removed'} admin rights for ${user.email}`)
    res.redirect(303, `${BASE}/users/${user._id}?done=${value ? 'admin-on' : 'admin-off'}`)
  })

  router.post('/users/:id/keys/revoke', async (req, res) => {
    if (!checkForm(req, res)) return
    const user = await overleaf.getUserDetails(req.params.id)
    if (!user) return res.status(404).send('Konto nicht gefunden.')
    if (req.body.id === 'all') {
      const count = await keyStore.revokeAll(user._id)
      console.log(`Admin ${req.admin.email} revoked all ${count} keys of ${user.email}`)
      return res.redirect(303, `${BASE}/users/${user._id}?done=keys-revoked`)
    }
    if (!ObjectId.isValid(String(req.body.id))) return res.status(400).send('Ungültiger Schlüssel.')
    await keyStore.revoke(user._id, req.body.id)
    console.log(`Admin ${req.admin.email} revoked key ${req.body.id} of ${user.email}`)
    res.redirect(303, `${BASE}/users/${user._id}?done=key-revoked`)
  })

  router.post('/users/:id/password-link', async (req, res) => {
    if (!checkForm(req, res)) return
    const user = await overleaf.getUserDetails(req.params.id)
    if (!user) return res.status(404).send('Konto nicht gefunden.')
    const newLink = await overleaf.createPasswordLink(user, baseUrl(req, config))
    console.log(`Admin ${req.admin.email} created a password link for ${user.email}`)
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
        title: 'KI-Nutzung',
        admin: req.admin,
        nonce,
        active: 'usage',
        body: '<h1>KI-Nutzung</h1><section><p>Das Protokoll ist abgeschaltet (<code>USAGE_LOG_DAYS=0</code>).</p></section>',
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
