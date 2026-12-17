// /mcp/admin/users: a list of every Overleaf account, for Overleaf admins.
// Overleaf Community Edition has no such page (it is part of Server Pro).
//
// Login works as on /mcp/keys: the browser's Overleaf session cookie is
// checked with Overleaf itself, then the account must have isAdmin set.
// The page only reads; it changes nothing.

import { randomBytes } from 'node:crypto'
import express from 'express'
import { escapeHtml, formatDate, overleafUserFromSession, sendPage } from './keysPage.js'

const PAGE_PATH = '/mcp/admin/users'
const ACTIVE_DAYS = 30

function fullName(u) {
  return [u.first_name, u.last_name].filter(Boolean).join(' ')
}

/** Last sign of life: lastActive (newer Overleaf versions) or the last login. */
function lastSeen(u) {
  const dates = [u.lastActive, u.lastLoggedIn].filter(Boolean).map(d => new Date(d))
  return dates.length ? new Date(Math.max(...dates)) : null
}

function status(u) {
  if (!u.hasPassword) return { key: 'invited', label: 'Einladung offen' }
  if (!u.confirmed) return { key: 'unconfirmed', label: 'E-Mail unbestätigt' }
  return { key: 'active', label: 'Aktiv' }
}

/** Users joined with their MCP key stats, in the shape the page and CSV use. */
export function userRows(users, keyStats = new Map()) {
  return users.map(u => {
    const keys = keyStats.get(u._id.toString()) || { count: 0, lastUsedAt: null }
    return {
      id: u._id.toString(),
      name: fullName(u),
      email: u.email,
      isAdmin: Boolean(u.isAdmin),
      status: status(u),
      signUpDate: u.signUpDate ? new Date(u.signUpDate) : null,
      lastSeen: lastSeen(u),
      loginCount: u.loginCount || 0,
      projectCount: u.projectCount || 0,
      mcpKeys: keys.count,
      mcpLastUsedAt: keys.lastUsedAt ? new Date(keys.lastUsedAt) : null,
    }
  })
}

function sortValue(date) {
  return date ? date.toISOString() : ''
}

export function renderUsersPage({ config, user, rows, nonce, now = new Date() }) {
  const activeSince = now.getTime() - ACTIVE_DAYS * 24 * 60 * 60 * 1000
  const stats = {
    total: rows.length,
    admins: rows.filter(r => r.isAdmin).length,
    invited: rows.filter(r => r.status.key === 'invited').length,
    active: rows.filter(r => r.lastSeen && r.lastSeen.getTime() >= activeSince).length,
    mcp: rows.filter(r => r.mcpKeys > 0).length,
  }
  const date = d => escapeHtml(d ? formatDate(d, config) : '–')

  const body = rows.length
    ? rows
        .map(
          r => `<tr data-status="${r.status.key}" data-admin="${r.isAdmin}" data-mcp="${r.mcpKeys > 0}">
        <td data-sort="${escapeHtml((r.name || r.email).toLowerCase())}">
          <div class="name">${escapeHtml(r.name || '–')}${r.isAdmin ? ' <span class="badge admin">Admin</span>' : ''}</div>
          <div class="email">${escapeHtml(r.email)}</div>
        </td>
        <td data-sort="${r.status.key}"><span class="badge ${r.status.key}">${escapeHtml(r.status.label)}</span></td>
        <td data-sort="${sortValue(r.signUpDate)}">${date(r.signUpDate)}</td>
        <td data-sort="${sortValue(r.lastSeen)}">${date(r.lastSeen)}</td>
        <td data-sort="${r.loginCount}" class="num">${r.loginCount}</td>
        <td data-sort="${r.projectCount}" class="num">${r.projectCount}</td>
        <td data-sort="${r.mcpKeys}" class="num">${r.mcpKeys ? `${r.mcpKeys}<div class="small">${r.mcpLastUsedAt ? date(r.mcpLastUsedAt) : 'nie benutzt'}</div>` : '–'}</td>
      </tr>`
        )
        .join('')
    : '<tr><td colspan="7" class="muted">Keine Nutzer.</td></tr>'

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<meta name="robots" content="noindex">
<title>Alle Nutzer · Overleaf</title>
<style nonce="${nonce}">
  :root { --green: #138a07; --red: #b42318; --amber: #8a5a00; --text: #1b222c; --muted: #5d6879; --line: #d9dde3; --bg: #f4f5f6; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); background: var(--bg); }
  header { background: #1b222c; color: #fff; padding: 14px 24px; display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
  header a { color: #fff; }
  main { max-width: 1200px; margin: 0 auto; padding: 24px; }
  section { background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 20px 24px; margin-bottom: 20px; }
  h1 { font-size: 26px; margin: 0 0 16px; }
  .muted, .small { color: var(--muted); }
  .small { font-size: 12px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .tile { background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; }
  .tile .value { font-size: 28px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .tile .label { color: var(--muted); font-size: 13px; }
  .tools { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 14px; }
  input[type=search], select, .button { font: inherit; padding: 7px 10px; border: 1px solid var(--line); border-radius: 6px; background: #fff; color: var(--text); }
  input[type=search] { flex: 1; min-width: 220px; }
  .button { text-decoration: none; }
  .count { margin-left: auto; color: var(--muted); font-size: 13px; }
  .scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-weight: 600; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .03em; white-space: nowrap; }
  th button { all: unset; cursor: pointer; }
  th button:focus-visible { outline: 2px solid var(--green); }
  th[aria-sort=ascending] button::after { content: " ▲"; }
  th[aria-sort=descending] button::after { content: " ▼"; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  tbody tr:hover { background: #fafbfc; }
  .name { font-weight: 600; }
  .email { color: var(--muted); font-size: 13px; word-break: break-all; }
  .badge { display: inline-block; font-size: 12px; padding: 1px 8px; border-radius: 10px; border: 1px solid; white-space: nowrap; font-weight: 500; }
  .badge.active { color: var(--green); border-color: #b7e1b1; background: #f3fbf2; }
  .badge.invited { color: var(--amber); border-color: #f0d9a8; background: #fff8e6; }
  .badge.unconfirmed { color: var(--muted); border-color: var(--line); background: #f4f5f6; }
  .badge.admin { color: #fff; background: #1b222c; border-color: #1b222c; }
</style>
</head>
<body>
<header>
  <strong>Overleaf · Verwaltung</strong>
  <span>${escapeHtml(fullName(user) || user.email)} · <a href="/admin">Manage Site</a> · <a href="/admin/register">Nutzer registrieren</a> · <a href="/project">Zurück zu Overleaf</a></span>
</header>
<main>
  <h1>Alle Nutzer</h1>
  <div class="tiles">
    <div class="tile"><div class="value">${stats.total}</div><div class="label">Konten</div></div>
    <div class="tile"><div class="value">${stats.active}</div><div class="label">aktiv in ${ACTIVE_DAYS} Tagen</div></div>
    <div class="tile"><div class="value">${stats.invited}</div><div class="label">Einladung offen</div></div>
    <div class="tile"><div class="value">${stats.admins}</div><div class="label">Admins</div></div>
    <div class="tile"><div class="value">${stats.mcp}</div><div class="label">mit MCP-Schlüssel</div></div>
  </div>

  <section>
    <div class="tools">
      <input type="search" id="filter" placeholder="Name oder E-Mail suchen" aria-label="Name oder E-Mail suchen">
      <select id="show" aria-label="Anzeigen">
        <option value="all">Alle</option>
        <option value="active">Aktiv</option>
        <option value="invited">Einladung offen</option>
        <option value="unconfirmed">E-Mail unbestätigt</option>
        <option value="admin">Admins</option>
        <option value="mcp">Mit MCP-Schlüssel</option>
      </select>
      <a class="button" href="${PAGE_PATH}.csv">CSV herunterladen</a>
      <span class="count" id="count" aria-live="polite">${rows.length} von ${rows.length}</span>
    </div>
    <div class="scroll">
    <table id="users">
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
    oder, bei neueren Overleaf-Versionen, die letzte Aktivität. Konten mit „Einladung offen“ wurden über
    „Nutzer registrieren“ angelegt, das Passwort ist aber noch nicht gesetzt. Nur Overleaf-Admins sehen diese Seite.</p>
  </section>
</main>
<script nonce="${nonce}">
  (function () {
    var table = document.getElementById('users')
    var tbody = table.tBodies[0]
    var rows = Array.prototype.slice.call(tbody.rows).filter(function (r) { return r.dataset.status })
    var filter = document.getElementById('filter')
    var show = document.getElementById('show')
    var count = document.getElementById('count')

    function apply() {
      var q = filter.value.trim().toLowerCase()
      var mode = show.value
      var visible = 0
      rows.forEach(function (r) {
        var ok = (!q || r.cells[0].textContent.toLowerCase().indexOf(q) !== -1) &&
          (mode === 'all' ||
           (mode === 'admin' && r.dataset.admin === 'true') ||
           (mode === 'mcp' && r.dataset.mcp === 'true') ||
           r.dataset.status === mode)
        r.hidden = !ok
        if (ok) visible++
      })
      count.textContent = visible + ' von ' + rows.length
    }
    filter.addEventListener('input', apply)
    show.addEventListener('change', apply)

    var headers = Array.prototype.slice.call(table.tHead.rows[0].cells)
    headers.forEach(function (th, col) {
      th.querySelector('button').addEventListener('click', function () {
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
  })()
</script>
</body>
</html>`
}

/** A CSV cell; values that a spreadsheet would run as a formula get a leading quote. */
function csvCell(value) {
  let s = value == null ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function renderUsersCsv(rows) {
  const iso = d => (d ? d.toISOString() : '')
  const lines = [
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
  ]
  // Semicolons and a byte order mark, so German Excel opens it correctly
  return '\ufeff' + lines.map(line => line.map(csvCell).join(';')).join('\r\n') + '\r\n'
}

export function adminRouter({ config, overleaf, keyStore }) {
  const router = express.Router()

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
      req.overleafUser = user
      next()
    } catch {
      res.status(502).send('Overleaf is not reachable right now. Try again in a moment.')
    }
  })

  async function loadRows() {
    const [users, keyStats] = await Promise.all([overleaf.listAllUsers(), keyStore.statsByUser()])
    return userRows(users, keyStats)
  }

  router.get('/', (req, res) => res.redirect(302, PAGE_PATH))

  router.get('/users', async (req, res) => {
    const nonce = randomBytes(16).toString('base64')
    const rows = await loadRows()
    sendPage(res, renderUsersPage({ config, user: req.overleafUser, rows, nonce }), nonce)
  })

  router.get('/users.csv', async (req, res) => {
    const rows = await loadRows()
    const day = new Date().toISOString().slice(0, 10)
    res
      .set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="overleaf-nutzer-${day}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      .send(renderUsersCsv(rows))
  })

  return router
}
