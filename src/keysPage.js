// /mcp/keys: a page where people who are logged in to Overleaf create and
// revoke their personal keys and learn how to connect Claude, ChatGPT and
// other MCP clients.
//
// Login is checked by asking Overleaf itself: the browser sends its Overleaf
// session cookie to /mcp/keys too (same site), and the server forwards it to
// Overleaf's /user/emails. So this server needs no session secrets.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { sourceFooter } from './source.js'
import { lang, locale, t, N } from './i18n.js'
import { THEME_SCRIPT, THEME_STYLE, themeHead } from './theme.js'
import { HEADER_STYLE, offeredAreas, pageHeader } from './header.js'
import { ZoteroClient, ZoteroError } from './zotero.js'
import { EXPIRY_CHOICES, KeyError, MAX_KEYS_PER_USER, MAX_NAME_LENGTH, describeScope, isExpired } from './keys.js'

const PAGE_PATH = '/mcp/keys'

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch])
}

/** The logged-in Overleaf user for this request, or null. */
export async function overleafUserFromSession(req, config, overleaf) {
  if (!req.headers.cookie) return null
  let res
  try {
    res = await fetch(`${config.webPublicUrl}/user/emails`, {
      headers: {
        cookie: req.headers.cookie,
        accept: 'application/json',
        'x-forwarded-proto': 'https',
        'x-forwarded-for': req.headers['x-forwarded-for'] || req.socket.remoteAddress || '',
      },
      redirect: 'manual',
    })
  } catch (err) {
    console.error('Could not reach Overleaf to check the session', err)
    throw err
  }
  if (res.status !== 200) return null
  const emails = await res.json().catch(() => null)
  if (!Array.isArray(emails) || emails.length === 0) return null
  const primary = emails.find(e => e.default) || emails[0]
  const userId = await overleaf.findUserIdByEmail(primary.email)
  if (!userId) return null
  return overleaf.getUser(userId)
}

export function formToken(config, userId) {
  return createHmac('sha256', config.token).update(`keys-form:${userId}`).digest('hex')
}

export function formTokenValid(config, userId, given) {
  const expected = Buffer.from(formToken(config, userId))
  const actual = Buffer.from(String(given || ''))
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

/**
 * Middleware: every route needs a logged-in Overleaf user, in req.overleafUser.
 * guestUrl: where visitors who are not logged in go when they open the start
 * page of the area (the menu entry), instead of the Overleaf login.
 */
export function requireOverleafUser(config, overleaf, backTo, guestUrl = null) {
  return async (req, res, next) => {
    try {
      const user = await overleafUserFromSession(req, config, overleaf)
      if (!user) {
        if (req.method === 'GET' && guestUrl && req.path === '/') return res.redirect(302, guestUrl)
        if (req.method === 'GET') return res.redirect(302, `/login?redir=${encodeURIComponent(backTo)}`)
        return res.status(401).send('Not logged in to Overleaf')
      }
      req.overleafUser = user
      next()
    } catch {
      res.status(502).send('Overleaf is not reachable right now. Try again in a moment.')
    }
  }
}

/** Refuse form posts that come from another site. */
export function sameOrigin(req, config) {
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin') return false
  const origin = req.headers.origin
  if (origin && config.publicUrl && origin !== new URL(config.publicUrl).origin) return false
  return true
}

export function baseUrl(req, config) {
  if (config.publicUrl) return config.publicUrl
  const proto = req.headers['x-forwarded-proto'] || req.protocol
  return `${proto}://${req.headers.host}`
}

export function formatDate(date, config) {
  if (!date) return t('noch nie')
  return new Date(date).toLocaleString(locale(), {
    timeZone: config.displayTimeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function copyField(value, label) {
  return `<div class="copy">
    <code>${escapeHtml(value)}</code>
    <button type="button" data-copy="${escapeHtml(value)}" aria-label="${escapeHtml(t('{label} kopieren', { label }))}">${t('Kopieren')}</button>
  </div>`
}

const TOOL_LABELS = {
  list_projects: N('Projekte aufgelistet'),
  list_files: N('Dateien aufgelistet'),
  read_file: N('Datei gelesen'),
  search_project: N('Projekt durchsucht'),
  write_file: N('Datei geschrieben'),
  edit_file: N('Datei bearbeitet'),
  upload_file: N('Datei hochgeladen'),
  create_upload_link: N('Upload-Link erzeugt'),
  delete_file: N('Datei gelöscht'),
  trash_project: N('Projekt in den Papierkorb'),
  restore_project: N('Projekt wiederhergestellt'),
  create_project: N('Projekt angelegt'),
  set_main_document: N('Hauptdokument gesetzt'),
  compile: N('Kompiliert'),
  view_pdf: N('PDF angesehen'),
  read_chat: N('Chat gelesen'),
  post_chat_message: N('Chat-Nachricht geschrieben'),
  list_comments: N('Kommentare gelesen'),
  add_comment: N('Kommentar angehängt'),
  reply_to_comment: N('Kommentar beantwortet'),
  resolve_comment: N('Kommentar erledigt'),
  list_tracked_changes: N('Vorschläge gelesen'),
  accept_tracked_changes: N('Vorschläge angenommen'),
  reject_tracked_changes: N('Vorschläge abgelehnt'),
  start_review: N('Begutachtung begonnen'),
  get_compile_log: N('Kompilier-Log gelesen'),
  get_download_link: N('Download-Link erzeugt'),
  list_history: N('Verlauf angesehen'),
  read_file_version: N('Alte Fassung gelesen'),
  diff_file: N('Unterschiede angesehen'),
  restore_file: N('Alte Fassung wiederhergestellt'),
  label_version: N('Version benannt'),
  word_count: N('Wörter gezählt'),
  move_file: N('Datei verschoben'),
  rename_project: N('Projekt umbenannt'),
  copy_project: N('Projekt kopiert'),
  add_reference: N('Literatur eingetragen'),
  check_bibliography: N('Literatur geprüft'),
  complete_references: N('Literatur ergänzt'),
  list_zotero_libraries: N('Zotero-Bibliotheken aufgelistet'),
  search_zotero: N('Zotero durchsucht'),
  compare_with_zotero: N('Mit Zotero abgeglichen'),
  lint_latex: N('LaTeX geprüft'),
  check_submission: N('Vor der Einreichung geprüft'),
  venue_profile: N('Konferenz-Profil gelesen'),
  list_templates: N('Vorlagen aufgelistet'),
  import_from_zotero: N('Aus Zotero übernommen'),
  export_docx: N('Als Word-Datei exportiert'),
  import_docx: N('Word-Datei übernommen'),
  read_docx: N('Word-Datei gelesen'),
}

export function toolLabel(tool) {
  return TOOL_LABELS[tool] ? t(TOOL_LABELS[tool]) : tool
}

/** Short text for the arguments of a logged call, e.g. "main.tex → old/main.tex". */
export function argsText(args = {}) {
  const parts = []
  if (args.from && args.to) parts.push(`${args.from} → ${args.to}`)
  else if (args.from_version || args.to_version) parts.push(`v${args.from_version || '?'} → v${args.to_version || t('jetzt')}`)
  for (const key of ['path', 'file', 'root_file', 'name', 'pages', 'dois', 'keys', 'bib_file', 'query', 'template', 'library', 'collection', 'venue']) {
    if (args[key]) parts.push(args[key])
  }
  if (args.version && !args.from_version) parts.push(`v${args.version}`)
  return parts.join(' · ')
}

/** Table of logged tool calls, shared with the admin pages. */
export function usageTable(entries, config, { showUser = false, users = new Map() } = {}) {
  if (!entries.length) return `<p class="muted">${t('Noch keine Aufrufe.')}</p>`
  const rows = entries
    .map(e => {
      const user = users.get(String(e.userId))
      const project = e.projectName || e.projectRef || ''
      return `<tr${e.ok ? '' : ' class="failed"'}>
        <td data-sort="${new Date(e.at).toISOString()}">${escapeHtml(formatDate(e.at, config))}</td>
        ${showUser ? `<td>${escapeHtml(user ? user.email : String(e.userId))}</td>` : ''}
        <td>${escapeHtml(e.keyId === 'server-token' ? t('Server-Token') : e.keyName || '')}</td>
        <td>${escapeHtml(toolLabel(e.tool))}<div class="small muted"><code>${escapeHtml(e.tool)}</code></div></td>
        <td>${escapeHtml(project)}<div class="small muted">${escapeHtml(argsText(e.args))}</div></td>
        <td>${e.ok ? '<span class="ok-mark">OK</span>' : `<span class="err-mark">${t('Fehler')}</span><div class="small muted">${escapeHtml(e.error || '')}</div>`}</td>
      </tr>`
    })
    .join('')
  return `<div class="scroll"><table class="usage">
    <thead><tr><th>${t('Zeit')}</th>${showUser ? `<th>${t('Konto')}</th>` : ''}<th>${t('Schlüssel')}</th><th>${t('Aktion')}</th><th>${t('Projekt')}</th><th>${t('Ergebnis')}</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`
}

function expiryText(key, config) {
  if (!key.expiresAt) return t('unbegrenzt')
  const date = escapeHtml(formatDate(key.expiresAt, config))
  return isExpired(key) ? `<span class="err-mark">${t('abgelaufen')}</span> ${date}` : t('bis {date}', { date })
}

function scopeCell(key, projectNames) {
  const names = (key.projectIds || []).map(id => projectNames.get(String(id)) || t('nicht mehr verfügbares Projekt'))
  return `${escapeHtml(describeScope(key))}${
    names.length ? `<div class="small muted">${names.map(escapeHtml).join(', ')}</div>` : ''
  }`
}

// Zotero's page for new keys, filled in: read the library and the groups
const ZOTERO_NEW_KEY = 'https://www.zotero.org/settings/keys/new?name=Overleaf&library_access=1&notes_access=0&write_access=0&all_groups=read'

/** The Zotero section: connect, or what is connected. */
export function zoteroSection({ account, token, config }) {
  const intro = `<p>${t('Verbinde dein Zotero, damit Assistenten Literatur daraus suchen und in die <code>.bib</code>-Datei eines Projekts übernehmen können. An deiner Zotero-Bibliothek ändert der Server nichts.')}</p>`
  const form = `<ol>
      <li>${t('Öffne <a href="{url}" target="_blank" rel="noopener">zotero.org → neuer Schlüssel</a>. Die Rechte sind schon passend ausgewählt: nur lesen, eigene Bibliothek und Gruppen.', { url: escapeHtml(ZOTERO_NEW_KEY) })}</li>
      <li>${t('Klicke dort auf <strong>Save Key</strong> und kopiere den Schlüssel.')}</li>
      <li>${t('Füge ihn hier ein:')}
        <form method="post" action="${PAGE_PATH}/zotero" class="create">
          <input type="hidden" name="form_token" value="${token}">
          <div class="row">
            <input type="password" name="zotero_key" maxlength="100" autocomplete="off" aria-label="${t('Zotero-Schlüssel')}" required>
            <button type="submit" class="primary">${t('Verbinden')}</button>
          </div>
        </form></li>
    </ol>`
  const stored = `<p class="muted">${t('Der Schlüssel wird verschlüsselt gespeichert. Alle deine Overleaf-Schlüssel oben können Zotero damit lesen, auch die für ausgewählte Projekte.')}</p>`
  if (!account) return `<section id="zotero"><h2>Zotero</h2>${intro}${form}${stored}</section>`
  if (!account.apiKey) {
    return `<section id="zotero"><h2>Zotero</h2><p class="warn">${t('Der gespeicherte Zotero-Schlüssel ist nicht mehr lesbar, weil der Server-Token geändert wurde. Bitte verbinde Zotero neu.')}</p>${form}</section>`
  }
  return `<section id="zotero"><h2>Zotero</h2>
    <p>${t('Verbunden mit dem Zotero-Konto <strong>{name}</strong> seit {date}.', { name: escapeHtml(account.username || account.zoteroUserId), date: escapeHtml(formatDate(account.connectedAt, config)) })}</p>
    ${account.canWrite ? `<p class="muted">${t('Dieser Zotero-Schlüssel darf auch schreiben. Der Server nutzt das nicht; sicherer ist ein Schlüssel, der nur lesen darf.')}</p>` : ''}
    ${stored}
    <form method="post" action="${PAGE_PATH}/zotero/disconnect">
      <input type="hidden" name="form_token" value="${token}">
      <button type="submit" class="danger">${t('Zotero trennen')}</button>
    </form>
  </section>`
}

function renderPage({ zotero, req, config, user, keys, projects = [], usage = [], usageDays = 0, serverToken, newKey, message, error, nonce }) {
  const base = baseUrl(req, config)
  const token = formToken(config, user._id)
  const keyOrPlaceholder = newKey || t('DEIN-SCHLÜSSEL')
  const connectorUrl = `${base}/mcp/${keyOrPlaceholder}`
  const claudeCode = `claude mcp add --transport http overleaf ${base}/mcp --header "Authorization: Bearer ${keyOrPlaceholder}"`
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ')
  const projectNames = new Map(projects.map(p => [p.id, p.name]))
  const projectChoices = projects.length
    ? projects
        .map(
          p => `<label class="choice"><input type="checkbox" name="projects" value="${escapeHtml(p.id)}"> ${escapeHtml(p.name)}${
            p.access === 'readOnly' ? ` <span class="muted small">${t('(nur Lesezugriff)')}</span>` : ''
          }</label>`
        )
        .join('')
    : `<p class="muted">${t('Du hast noch keine Projekte.')}</p>`
  const expiryOptions = EXPIRY_CHOICES.map(
    d => `<option value="${d}"${d === 0 ? ' selected' : ''}>${d ? t('{n} Tage', { n: d }) : t('unbegrenzt')}</option>`
  ).join('')

  const urlField = newKey
    ? copyField(connectorUrl, t('Adresse'))
    : `<code>${escapeHtml(connectorUrl)}</code> ${t('(erst einen Schlüssel erstellen)')}`
  const notEnabled = app => `<p>${t('Auf diesem Server ist die Verbindung über {app} nicht freigeschaltet (<code>ALLOW_TOKEN_IN_PATH</code>). Frag die Person, die Overleaf betreibt.', { app })}</p>`

  const claudeAi = config.allowTokenInPath
    ? `<ol>
        <li>${t('Öffne in claude.ai <strong>Einstellungen → Connectors</strong>.')}</li>
        <li>${t('Klicke auf <strong>Benutzerdefinierten Connector hinzufügen</strong>.')}</li>
        <li>Name: <code>Overleaf</code></li>
        <li>URL: ${urlField}</li>
        <li>${t('Die Felder unter „Erweiterte Einstellungen“ leer lassen und <strong>Hinzufügen</strong> klicken.')}</li>
        <li>${t('In einem Chat über das Werkzeug-Menü unten im Eingabefeld <strong>Overleaf</strong> einschalten.')}</li>
      </ol>`
    : notEnabled('claude.ai')

  // Steps as in OpenAI's help article "Connecting custom MCP servers in
  // ChatGPT" (Plugins page, December 2026). ChatGPT's menus are in English.
  const chatGpt = config.allowTokenInPath
    ? `<ol>
        <li>${t('Öffne <strong>chatgpt.com/plugins</strong> im Browser.')}</li>
        <li>${t('Klicke auf den <strong>Plus-Knopf</strong> und dann auf <strong>Add custom MCP server</strong>.')}</li>
        <li>${t('Name: <code>Overleaf</code>, Beschreibung z. B. <code>Overleaf-Projekte lesen, bearbeiten und kompilieren</code>')}</li>
        <li>${t('Unter <strong>Connection</strong> diese URL eintragen: {url}', { url: urlField })}</li>
        <li>${t('Authentifizierung: <strong>keine</strong> (No authentication) – der Schlüssel steckt schon in der URL.')}</li>
        <li>${t('Den Haken bei <strong>I understand and want to continue</strong> setzen und <strong>Create as a plugin</strong> klicken. ChatGPT zeigt dann die Werkzeuge des Servers an.')}</li>
        <li>${t('Im Chat <strong>@</strong> tippen und <strong>Overleaf</strong> auswählen. Vor Änderungen fragt ChatGPT nach deiner Bestätigung.')}</li>
      </ol>
      <p class="muted">${t('Laut OpenAI gibt es eigene MCP-Server in ChatGPT Business, Enterprise und Edu, im Browser; bei Business dürfen nur Admins und Owner sie anlegen. Fehlt bei dir der Punkt „Add custom MCP server“, erlaubt dein ChatGPT-Tarif oder dein Arbeitsbereich das nicht.')}</p>`
    : notEnabled('ChatGPT')

  // The server token from config/overleaf-mcp.env, shown only to the account
  // it acts as. It is managed in the configuration, not here.
  const serverTokenRow = serverToken
    ? `<tr class="server-token">
          <td>${t('Server-Token')}</td>
          <td><code>${escapeHtml(serverToken.hint)}…</code></td>
          <td>${t('bei der Installation')}</td>
          <td>${serverToken.lastUsedAt ? escapeHtml(formatDate(serverToken.lastUsedAt, config)) : t('unbekannt')}</td>
          <td>${t('Lesen und ändern · alle Projekte')}<div class="small muted">${t('unbegrenzt')}</div></td>
          <td class="muted">${t('auf dem Server')}</td>
        </tr>`
    : ''

  const keyRows = serverTokenRow + (keys.length
    ? keys
        .map(
          k => `<tr>
          <td>${escapeHtml(k.name)}</td>
          <td><code>olmcp_${escapeHtml(k.hint)}…</code></td>
          <td>${escapeHtml(formatDate(k.createdAt, config))}</td>
          <td>${escapeHtml(formatDate(k.lastUsedAt, config))}</td>
          <td>${scopeCell(k, projectNames)}<div class="small muted">${expiryText(k, config)}</div></td>
          <td>
            <form method="post" action="${PAGE_PATH}/revoke" class="revoke">
              <input type="hidden" name="form_token" value="${token}">
              <input type="hidden" name="id" value="${escapeHtml(k._id)}">
              <button type="submit" class="danger">${t('Widerrufen')}</button>
            </form>
          </td>
        </tr>`
        )
        .join('')
    : serverToken ? '' : `<tr><td colspan="6" class="muted">${t('Noch keine Schlüssel.')}</td></tr>`)

  return `<!DOCTYPE html>
<html lang="${lang()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${t('Claude und ChatGPT mit Overleaf verbinden')}</title>
${themeHead(nonce)}
<style nonce="${nonce}">${THEME_STYLE}${HEADER_STYLE}
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); background: var(--bg); }
  main { max-width: 860px; margin: 0 auto; padding: 24px; }
  footer.source { max-width: 860px; margin: 0 auto; padding: 0 24px 24px; color: var(--muted); font-size: 13px; }
  footer.source a { color: inherit; }
  section { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 20px 24px; margin-bottom: 20px; }
  main a { color: var(--link); }
  h1 { font-size: 26px; margin: 0 0 6px; }
  h2 { font-size: 19px; margin: 0 0 12px; }
  h3 { font-size: 16px; margin: 18px 0 8px; }
  .muted { color: var(--muted); }
  .step { display: inline-flex; width: 26px; height: 26px; border-radius: 50%; background: var(--button); color: #fff; align-items: center; justify-content: center; font-size: 14px; margin-right: 8px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 14px; background: var(--code); padding: 1px 5px; border-radius: 4px; word-break: break-all; }
  .copy { display: flex; gap: 8px; align-items: stretch; margin: 6px 0; }
  .copy code { flex: 1; padding: 8px 10px; display: block; }
  button, input[type=text], input[type=password] { font: inherit; }
  button { color: var(--text); cursor: pointer; border: 1px solid var(--line); background: var(--surface); border-radius: 6px; padding: 6px 12px; }
  button.primary { background: var(--button); border-color: var(--button); color: #fff; padding: 8px 16px; }
  button.primary:hover { background: var(--button-hover); }
  button.danger { color: var(--red); border-color: var(--red-line); }
  input[type=text], input[type=password] { background: var(--surface); color: var(--text); padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; width: min(100%, 360px); }
  form.create .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  table { width: 100%; border-collapse: collapse; font-size: 15px; }
  th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--line); vertical-align: middle; }
  th { font-weight: 600; color: var(--muted); font-size: 13px; text-transform: uppercase; letter-spacing: .03em; }
  .newkey { border: 2px solid var(--green); background: var(--green-bg); }
  .notice { padding: 10px 14px; border-radius: 6px; margin-bottom: 20px; }
  .notice.ok { background: var(--ok-bg); border: 1px solid var(--green-line); }
  .notice.err { background: var(--red-bg); border: 1px solid var(--red-line); }
  .warn { color: var(--red); font-weight: 600; }
  ul, ol { padding-left: 22px; }
  li { margin: 4px 0; }
  .examples li { font-style: italic; }
  .small { font-size: 13px; }
  fieldset { border: 1px solid var(--line); border-radius: 6px; padding: 10px 14px; margin: 12px 0; }
  legend { font-weight: 600; padding: 0 4px; }
  label.choice { display: block; margin: 4px 0; }
  .projects { max-height: 220px; overflow-y: auto; margin: 6px 0 0 24px; }
  select { color: var(--text); font: inherit; padding: 6px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
  .scroll { overflow-x: auto; }
  .ok-mark { color: var(--green); font-weight: 600; }
  .err-mark { color: var(--red); font-weight: 600; }
  tr.failed { background: var(--red-soft); }
  table.usage td { vertical-align: top; font-size: 14px; }
  @media (max-width: 640px) { table.keys th:nth-child(3), table.keys td:nth-child(3), table.keys th:nth-child(4), table.keys td:nth-child(4) { display: none; } }
</style>
</head>
<body>
${pageHeader({ area: 'keys', name: name || user.email, areas: offeredAreas(config, user) })}
<main>
  <h1>${t('Claude und ChatGPT mit Overleaf verbinden')}</h1>
  <p class="muted">${t('Mit einem persönlichen Schlüssel kann ein KI-Assistent deine Overleaf-Projekte lesen, bearbeiten und kompilieren – mit denselben Rechten wie du. Das geht in claude.ai, ChatGPT, Claude Code und anderen Programmen, die MCP unterstützen.')}</p>

  ${message ? `<div class="notice ok">${escapeHtml(message)}</div>` : ''}
  ${error ? `<div class="notice err">${escapeHtml(error)}</div>` : ''}

  ${
    newKey
      ? `<section class="newkey">
    <h2>${t('Dein neuer Schlüssel')}</h2>
    ${copyField(newKey, t('Schlüssel'))}
    <p class="warn">${t('Er wird nur jetzt angezeigt. Richte die Verbindung gleich ein (Schritt 2 unten) – die Anleitungen enthalten ihn schon.')}</p>
  </section>`
      : ''
  }

  <section>
    <h2><span class="step">1</span>${t('Schlüssel erstellen')}</h2>
    <p>${t('Erstelle einen Schlüssel pro Gerät oder Programm. So kannst du einzelne später widerrufen. Gib einem Schlüssel nur so viel, wie der Assistent braucht.')}</p>
    <form method="post" action="${PAGE_PATH}" class="create">
      <input type="hidden" name="form_token" value="${token}">
      <div class="row">
        <input type="text" name="name" maxlength="${MAX_NAME_LENGTH}" placeholder="${t('Name, z. B. ChatGPT oder claude.ai')}" aria-label="${t('Name des Schlüssels')}" required>
      </div>
      <fieldset>
        <legend>${t('Was darf der Assistent?')}</legend>
        <label class="choice"><input type="radio" name="access" value="write" checked> ${t('Lesen und ändern')}</label>
        <label class="choice"><input type="radio" name="access" value="read"> ${t('Nur lesen')} <span class="muted small">${t('(lesen, suchen, kompilieren, PDF ansehen – nichts ändern)')}</span></label>
      </fieldset>
      <fieldset>
        <legend>${t('Welche Projekte?')}</legend>
        <label class="choice"><input type="radio" name="scope" value="all" checked> ${t('Alle meine Projekte, auch künftige')}</label>
        <label class="choice"><input type="radio" name="scope" value="some"> ${t('Nur die ausgewählten:')}</label>
        <div class="projects">${projectChoices}</div>
      </fieldset>
      <fieldset>
        <legend>${t('Wie lange?')}</legend>
        <label>${t('Gültig')} <select name="expires">${expiryOptions}</select></label>
      </fieldset>
      <button type="submit" class="primary">${t('Schlüssel erstellen')}</button>
    </form>
  </section>

  <section>
    <h2><span class="step">2</span>${t('Verbinden')}</h2>
    <h3>${t('In claude.ai (Browser, Desktop- und Handy-App)')}</h3>
    ${claudeAi}
    <h3>${t('In ChatGPT')}</h3>
    ${chatGpt}
    <h3>${t('In Claude Code (Terminal)')}</h3>
    <p>${t('Diesen Befehl einmal ausführen:')}</p>
    ${newKey ? copyField(claudeCode, t('Befehl')) : `<p><code>${escapeHtml(claudeCode)}</code></p>`}
    ${newKey ? '' : `<p class="muted">${t('Erstelle zuerst einen Schlüssel, dann steht er hier schon eingesetzt.')}</p>`}
  </section>

  <section>
    <h2><span class="step">3</span>${t('Ausprobieren')}</h2>
    <p>${t('Bitte Claude oder ChatGPT zum Beispiel:')}</p>
    <ul class="examples">
      <li>${t('„Zeig mir meine Overleaf-Projekte.“')}</li>
      <li>${t('„Lies die Einleitung meines Papers und schlag Kürzungen vor.“')}</li>
      <li>${t('„Kompiliere das Projekt und behebe die Fehler.“')}</li>
    </ul>
    <p class="muted">${t('Änderungen erscheinen sofort für alle, die das Projekt gerade offen haben, wie bei einer Person, die mitschreibt. Im Versionsverlauf stehen sie als „via Git“.')}</p>
  </section>

  <section>
    <h2>${t('Deine Schlüssel')}</h2>
    <div class="scroll"><table class="keys">
      <thead><tr><th>Name</th><th>${t('Erkennung')}</th><th>${t('Erstellt')}</th><th>${t('Zuletzt benutzt')}</th><th>${t('Rechte')}</th><th></th></tr></thead>
      <tbody>${keyRows}</tbody>
    </table></div>
    <p class="muted">${t('Höchstens {n} Schlüssel. Ein widerrufener Schlüssel funktioniert sofort nicht mehr.', { n: MAX_KEYS_PER_USER })}</p>
    ${serverToken ? `<p class="muted">${t('Der <strong>Server-Token</strong> gehört zur Installation und arbeitet mit deinem Konto. Er steht in <code>config/overleaf-mcp.env</code> (<code>MCP_TOKEN</code>) und lässt sich nur dort ändern; danach <code>bin/docker-compose up -d --force-recreate overleaf-mcp</code> im Toolkit-Ordner. Für den Alltag sind persönliche Schlüssel besser, weil du sie hier einzeln widerrufen kannst. „Zuletzt benutzt“ zählt erst seit dem letzten Neustart des Servers.')}</p>` : ''}
  </section>

  ${zotero ? zoteroSection({ account: zotero.account, token, config }) : ''}

  <section>
    <h2>${t('Was deine Assistenten getan haben')}</h2>
    ${
      usageDays
        ? `<p class="muted">${t('Die letzten Aufrufe über deine Schlüssel. Gespeichert werden Zeit, Schlüssel, Aktion, Projekt und Dateiname, keine Inhalte. Einträge werden nach {days} Tagen gelöscht. Siehst du hier etwas, das du nicht warst, widerrufe den Schlüssel.', { days: usageDays })}</p>
    ${usageTable(usage, config)}`
        : `<p class="muted">${t('Auf diesem Server ist das Protokoll abgeschaltet.')}</p>`
    }
  </section>

  <section>
    <h2>${t('Gut zu wissen')}</h2>
    <ul>
      <li>${t('Ein Schlüssel mit „Lesen und ändern“ für alle Projekte ist so viel wert wie dein Passwort: Wer ihn hat, kann deine Projekte lesen, ändern und Dateien löschen. Gib ihn nicht weiter. Hast du ihn verloren oder versehentlich geteilt, widerrufe ihn hier.')}</li>
      <li>${t('Ein Schlüssel „Nur lesen“ zeigt dem Assistenten keine Werkzeuge zum Ändern, und der Server lehnt Änderungen damit auch sonst ab. Ein Schlüssel für ausgewählte Projekte sieht nur diese und kann keine neuen anlegen.')}</li>
      <li>${t('Der Assistent sieht deine eigenen Projekte und die, die mit dir geteilt sind. Wo du nur lesen darfst, kann auch er nur lesen.')}</li>
      <li>${t('Archivierte und gelöschte Projekte zeigt er nur auf Nachfrage.')}</li>
      ${
        config.callsPerMinute || config.compilesPerMinute
          ? `<li>${t('Damit ein Assistent, der in einer Schleife hängt, den Server nicht lahmlegt, gelten pro Schlüssel und Minute Grenzen: {limits}.', {
              limits: [
                config.callsPerMinute && t('{n} Aufrufe', { n: config.callsPerMinute }),
                config.compilesPerMinute && t('{n}-mal Kompilieren', { n: config.compilesPerMinute }),
              ].filter(Boolean).join(', '),
            })}</li>`
          : ''
      }
      <li>${t('Andere MCP-Programme verbinden sich mit <code>{url}</code> (Streamable HTTP) und dem Header <code>Authorization: Bearer &lt;Schlüssel&gt;</code>, oder mit der Adresse samt Schlüssel wie oben.', { url: `${escapeHtml(base)}/mcp` })}</li>
    </ul>
  </section>
</main>
${sourceFooter(config.sourceUrl)}
<script nonce="${nonce}">${THEME_SCRIPT}
  document.querySelectorAll('[data-copy]').forEach(function (button) {
    button.addEventListener('click', function () {
      navigator.clipboard.writeText(button.dataset.copy).then(function () {
        var label = button.textContent
        button.textContent = ${JSON.stringify(t('Kopiert'))}
        setTimeout(function () { button.textContent = label }, 1500)
      })
    })
  })
  // Ticking a project switches to "only the selected projects"
  document.querySelectorAll('input[name=projects]').forEach(function (box) {
    box.addEventListener('change', function () {
      if (box.checked) document.querySelector('input[name=scope][value=some]').checked = true
    })
  })
  document.querySelectorAll('form.revoke').forEach(function (form) {
    form.addEventListener('submit', function (event) {
      if (!confirm(${JSON.stringify(t('Diesen Schlüssel widerrufen? Verbindungen, die ihn nutzen, hören sofort auf zu funktionieren.'))})) {
        event.preventDefault()
      }
    })
  })
</script>
</body>
</html>`
}

export function sendPage(res, html, nonce, status = 200) {
  res
    .status(status)
    .set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    })
    .send(html)
}

/** Key options from the form; project ids must be the user's own projects. */
export async function keyOptions(body, scopedOverleaf) {
  const readOnly = body.access === 'read'
  const expiresInDays = Number(body.expires) || 0
  let projectIds = null
  if (body.scope === 'some') {
    const chosen = [].concat(body.projects || []).map(String)
    const mine = new Set((await scopedOverleaf.listProjects({ includeArchived: true })).map(p => p.id))
    projectIds = chosen.filter(id => mine.has(id))
    if (projectIds.length !== chosen.length) throw new KeyError(t('Eines der Projekte gibt es nicht mehr. Lade die Seite neu.'))
  }
  return { readOnly, projectIds, expiresInDays }
}

export function keysRouter({ config, overleaf, keyStore, usageLog, serverTokenInfo, zotero = null }) {
  const router = express.Router()
  router.use(express.urlencoded({ extended: false, limit: '10kb' }))

  router.use(requireOverleafUser(config, overleaf, PAGE_PATH))

  async function show(req, res, extra = {}) {
    const nonce = randomBytes(16).toString('base64')
    const userId = req.overleafUser._id
    const [keys, projects, usage, zoteroAccount] = await Promise.all([
      keyStore.list(userId),
      overleaf.forUser(userId).listProjects(),
      usageLog?.enabled ? usageLog.list({ userId, limit: 50 }) : [],
      zotero?.get(userId),
    ])
    const serverToken = serverTokenInfo?.(userId) || null
    const html = renderPage({
      req,
      config,
      user: req.overleafUser,
      keys,
      projects,
      usage,
      usageDays: usageLog?.enabled ? usageLog.days : 0,
      serverToken,
      zotero: zotero && { account: zoteroAccount },
      nonce,
      ...extra,
    })
    sendPage(res, html, nonce, extra.status)
  }

  function checkForm(req, res) {
    if (!sameOrigin(req, config) || !formTokenValid(config, req.overleafUser._id, req.body?.form_token)) {
      res.status(403).send('Form expired or sent from another site. Reload the page and try again.')
      return false
    }
    return true
  }

  router.get('/', async (req, res) => {
    const message =
      req.query.revoked === '1'
        ? t('Schlüssel widerrufen.')
        : { connected: t('Zotero ist verbunden.'), disconnected: t('Zotero ist getrennt, der Zotero-Schlüssel ist hier gelöscht. Auf zotero.org gilt er weiter, bis du ihn dort löschst.') }[req.query.zotero]
    await show(req, res, { message })
  })

  router.post('/', async (req, res) => {
    if (!checkForm(req, res)) return
    try {
      const options = await keyOptions(req.body, overleaf.forUser(req.overleafUser._id))
      const newKey = await keyStore.create(req.overleafUser._id, req.body.name, options)
      await show(req, res, { newKey })
    } catch (err) {
      if (err instanceof KeyError) return show(req, res, { error: err.message, status: 400 })
      throw err
    }
  })

  router.post('/revoke', async (req, res) => {
    if (!checkForm(req, res)) return
    await keyStore.revoke(req.overleafUser._id, req.body.id)
    res.redirect(303, `${PAGE_PATH}?revoked=1`)
  })

  if (zotero) {
    router.post('/zotero', async (req, res) => {
      if (!checkForm(req, res)) return
      const apiKey = String(req.body.zotero_key || '').trim()
      const refuse = error => show(req, res, { error, status: 400 })
      if (!/^[A-Za-z0-9]{8,100}$/.test(apiKey)) return refuse(t('Das sieht nicht nach einem Zotero-Schlüssel aus.'))
      try {
        const account = await new ZoteroClient({ apiKey, baseUrl: config.zoteroUrl }).whoAmI()
        if (!account.canRead) return refuse(t('Dieser Zotero-Schlüssel darf keine Bibliothek lesen. Erstelle einen mit „Allow library access“.'))
        await zotero.save(req.overleafUser._id, apiKey, account)
      } catch (err) {
        if (!(err instanceof ZoteroError)) throw err
        return refuse(
          ['forbidden', 'not-found'].includes(err.code)
            ? t('Zotero kennt diesen Schlüssel nicht.')
            : t('Zotero ist gerade nicht erreichbar. Versuch es später noch einmal.')
        )
      }
      res.redirect(303, `${PAGE_PATH}?zotero=connected`)
    })

    router.post('/zotero/disconnect', async (req, res) => {
      if (!checkForm(req, res)) return
      await zotero.remove(req.overleafUser._id)
      res.redirect(303, `${PAGE_PATH}?zotero=disconnected`)
    })
  }

  return router
}
