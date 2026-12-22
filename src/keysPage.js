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

function formToken(config, userId) {
  return createHmac('sha256', config.token).update(`keys-form:${userId}`).digest('hex')
}

function formTokenValid(config, userId, given) {
  const expected = Buffer.from(formToken(config, userId))
  const actual = Buffer.from(String(given || ''))
  return expected.length === actual.length && timingSafeEqual(expected, actual)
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
  if (!date) return 'noch nie'
  return new Date(date).toLocaleString('de-DE', {
    timeZone: config.displayTimeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function copyField(value, label) {
  return `<div class="copy">
    <code>${escapeHtml(value)}</code>
    <button type="button" data-copy="${escapeHtml(value)}" aria-label="${escapeHtml(label)} kopieren">Kopieren</button>
  </div>`
}

const TOOL_LABELS = {
  list_projects: 'Projekte aufgelistet',
  list_files: 'Dateien aufgelistet',
  read_file: 'Datei gelesen',
  search_project: 'Projekt durchsucht',
  write_file: 'Datei geschrieben',
  edit_file: 'Datei bearbeitet',
  upload_file: 'Datei hochgeladen',
  delete_file: 'Datei gelöscht',
  trash_project: 'Projekt in den Papierkorb',
  restore_project: 'Projekt wiederhergestellt',
  create_project: 'Projekt angelegt',
  set_main_document: 'Hauptdokument gesetzt',
  compile: 'Kompiliert',
  view_pdf: 'PDF angesehen',
  read_chat: 'Chat gelesen',
  post_chat_message: 'Chat-Nachricht geschrieben',
  get_compile_log: 'Kompilier-Log gelesen',
  get_download_link: 'Download-Link erzeugt',
  list_history: 'Verlauf angesehen',
  read_file_version: 'Alte Fassung gelesen',
  diff_file: 'Unterschiede angesehen',
  restore_file: 'Alte Fassung wiederhergestellt',
  label_version: 'Version benannt',
  word_count: 'Wörter gezählt',
  move_file: 'Datei verschoben',
  rename_project: 'Projekt umbenannt',
  copy_project: 'Projekt kopiert',
  add_reference: 'Literatur eingetragen',
}

export function toolLabel(tool) {
  return TOOL_LABELS[tool] || tool
}

/** Short text for the arguments of a logged call, e.g. "main.tex → old/main.tex". */
export function argsText(args = {}) {
  const parts = []
  if (args.from && args.to) parts.push(`${args.from} → ${args.to}`)
  else if (args.from_version || args.to_version) parts.push(`v${args.from_version || '?'} → v${args.to_version || 'jetzt'}`)
  for (const key of ['path', 'file', 'root_file', 'name', 'pages', 'dois', 'bib_file', 'query']) {
    if (args[key]) parts.push(args[key])
  }
  if (args.version && !args.from_version) parts.push(`v${args.version}`)
  return parts.join(' · ')
}

/** Table of logged tool calls, shared with the admin pages. */
export function usageTable(entries, config, { showUser = false, users = new Map() } = {}) {
  if (!entries.length) return '<p class="muted">Noch keine Aufrufe.</p>'
  const rows = entries
    .map(e => {
      const user = users.get(String(e.userId))
      const project = e.projectName || e.projectRef || ''
      return `<tr${e.ok ? '' : ' class="failed"'}>
        <td data-sort="${new Date(e.at).toISOString()}">${escapeHtml(formatDate(e.at, config))}</td>
        ${showUser ? `<td>${escapeHtml(user ? user.email : String(e.userId))}</td>` : ''}
        <td>${escapeHtml(e.keyName || '')}</td>
        <td>${escapeHtml(toolLabel(e.tool))}<div class="small muted"><code>${escapeHtml(e.tool)}</code></div></td>
        <td>${escapeHtml(project)}<div class="small muted">${escapeHtml(argsText(e.args))}</div></td>
        <td>${e.ok ? '<span class="ok-mark">OK</span>' : `<span class="err-mark">Fehler</span><div class="small muted">${escapeHtml(e.error || '')}</div>`}</td>
      </tr>`
    })
    .join('')
  return `<div class="scroll"><table class="usage">
    <thead><tr><th>Zeit</th>${showUser ? '<th>Konto</th>' : ''}<th>Schlüssel</th><th>Aktion</th><th>Projekt</th><th>Ergebnis</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`
}

function expiryText(key, config) {
  if (!key.expiresAt) return 'unbegrenzt'
  const date = escapeHtml(formatDate(key.expiresAt, config))
  return isExpired(key) ? `<span class="err-mark">abgelaufen</span> ${date}` : `bis ${date}`
}

function scopeCell(key, projectNames) {
  const names = (key.projectIds || []).map(id => projectNames.get(String(id)) || 'nicht mehr verfügbares Projekt')
  return `${escapeHtml(describeScope(key))}${
    names.length ? `<div class="small muted">${names.map(escapeHtml).join(', ')}</div>` : ''
  }`
}

function renderPage({ req, config, user, keys, projects = [], usage = [], usageDays = 0, serverToken, newKey, message, error, nonce }) {
  const base = baseUrl(req, config)
  const token = formToken(config, user._id)
  const keyOrPlaceholder = newKey || 'DEIN-SCHLÜSSEL'
  const connectorUrl = `${base}/mcp/${keyOrPlaceholder}`
  const claudeCode = `claude mcp add --transport http overleaf ${base}/mcp --header "Authorization: Bearer ${keyOrPlaceholder}"`
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ')
  const projectNames = new Map(projects.map(p => [p.id, p.name]))
  const projectChoices = projects.length
    ? projects
        .map(
          p => `<label class="choice"><input type="checkbox" name="projects" value="${escapeHtml(p.id)}"> ${escapeHtml(p.name)}${
            p.access === 'readOnly' ? ' <span class="muted small">(nur Lesezugriff)</span>' : ''
          }</label>`
        )
        .join('')
    : '<p class="muted">Du hast noch keine Projekte.</p>'
  const expiryOptions = EXPIRY_CHOICES.map(
    d => `<option value="${d}"${d === 0 ? ' selected' : ''}>${d ? `${d} Tage` : 'unbegrenzt'}</option>`
  ).join('')

  const urlField = newKey
    ? copyField(connectorUrl, 'Adresse')
    : `<code>${escapeHtml(connectorUrl)}</code> (erst einen Schlüssel erstellen)`
  const notEnabled = app => `<p>Auf diesem Server ist die Verbindung über ${app} nicht freigeschaltet
        (<code>ALLOW_TOKEN_IN_PATH</code>). Frag die Person, die Overleaf betreibt.</p>`

  const claudeAi = config.allowTokenInPath
    ? `<ol>
        <li>Öffne in claude.ai <strong>Einstellungen → Connectors</strong>.</li>
        <li>Klicke auf <strong>Benutzerdefinierten Connector hinzufügen</strong>.</li>
        <li>Name: <code>Overleaf</code></li>
        <li>URL: ${urlField}</li>
        <li>Die Felder unter „Erweiterte Einstellungen“ leer lassen und <strong>Hinzufügen</strong> klicken.</li>
        <li>In einem Chat über das Werkzeug-Menü unten im Eingabefeld <strong>Overleaf</strong> einschalten.</li>
      </ol>`
    : notEnabled('claude.ai')

  // Steps as in OpenAI's help article "Connecting custom MCP servers in
  // ChatGPT" (Plugins page, December 2026). ChatGPT's menus are in English.
  const chatGpt = config.allowTokenInPath
    ? `<ol>
        <li>Öffne <strong>chatgpt.com/plugins</strong> im Browser.</li>
        <li>Klicke auf den <strong>Plus-Knopf</strong> und dann auf <strong>Add custom MCP server</strong>.</li>
        <li>Name: <code>Overleaf</code>, Beschreibung z. B. <code>Overleaf-Projekte lesen, bearbeiten und kompilieren</code></li>
        <li>Unter <strong>Connection</strong> diese URL eintragen: ${urlField}</li>
        <li>Authentifizierung: <strong>keine</strong> (No authentication) – der Schlüssel steckt schon in der URL.</li>
        <li>Den Haken bei <strong>I understand and want to continue</strong> setzen und <strong>Create as a plugin</strong> klicken.
          ChatGPT zeigt dann die Werkzeuge des Servers an.</li>
        <li>Im Chat <strong>@</strong> tippen und <strong>Overleaf</strong> auswählen. Vor Änderungen fragt ChatGPT nach deiner Bestätigung.</li>
      </ol>
      <p class="muted">Laut OpenAI gibt es eigene MCP-Server in ChatGPT Business, Enterprise und Edu, im Browser;
      bei Business dürfen nur Admins und Owner sie anlegen. Fehlt bei dir der Punkt „Add custom MCP server“,
      erlaubt dein ChatGPT-Tarif oder dein Arbeitsbereich das nicht.</p>`
    : notEnabled('ChatGPT')

  // The server token from config/overleaf-mcp.env, shown only to the account
  // it acts as. It is managed in the configuration, not here.
  const serverTokenRow = serverToken
    ? `<tr class="server-token">
          <td>Server-Token</td>
          <td><code>${escapeHtml(serverToken.hint)}…</code></td>
          <td>bei der Installation</td>
          <td>${serverToken.lastUsedAt ? escapeHtml(formatDate(serverToken.lastUsedAt, config)) : 'unbekannt'}</td>
          <td>Lesen und ändern · alle Projekte<div class="small muted">unbegrenzt</div></td>
          <td class="muted">auf dem Server</td>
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
              <button type="submit" class="danger">Widerrufen</button>
            </form>
          </td>
        </tr>`
        )
        .join('')
    : serverToken ? '' : '<tr><td colspan="6" class="muted">Noch keine Schlüssel.</td></tr>')

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>Claude und ChatGPT mit Overleaf verbinden</title>
<style nonce="${nonce}">
  :root { --green: #138a07; --green-dark: #0b6a03; --red: #b42318; --text: #1b222c; --muted: #5d6879; --line: #d9dde3; --bg: #f4f5f6; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); background: var(--bg); }
  header { background: #1b222c; color: #fff; padding: 14px 24px; display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
  header a { color: #fff; }
  main { max-width: 860px; margin: 0 auto; padding: 24px; }
  footer.source { max-width: 860px; margin: 0 auto; padding: 0 24px 24px; color: var(--muted); font-size: 13px; }
  footer.source a { color: inherit; }
  section { background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 20px 24px; margin-bottom: 20px; }
  h1 { font-size: 26px; margin: 0 0 6px; }
  h2 { font-size: 19px; margin: 0 0 12px; }
  h3 { font-size: 16px; margin: 18px 0 8px; }
  .muted { color: var(--muted); }
  .step { display: inline-flex; width: 26px; height: 26px; border-radius: 50%; background: var(--green); color: #fff; align-items: center; justify-content: center; font-size: 14px; margin-right: 8px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 14px; background: #eef0f2; padding: 1px 5px; border-radius: 4px; word-break: break-all; }
  .copy { display: flex; gap: 8px; align-items: stretch; margin: 6px 0; }
  .copy code { flex: 1; padding: 8px 10px; display: block; }
  button, input[type=text] { font: inherit; }
  button { cursor: pointer; border: 1px solid var(--line); background: #fff; border-radius: 6px; padding: 6px 12px; }
  button.primary { background: var(--green); border-color: var(--green); color: #fff; padding: 8px 16px; }
  button.primary:hover { background: var(--green-dark); }
  button.danger { color: var(--red); border-color: #f1b0aa; }
  input[type=text] { padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; width: min(100%, 360px); }
  form.create .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  table { width: 100%; border-collapse: collapse; font-size: 15px; }
  th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--line); vertical-align: middle; }
  th { font-weight: 600; color: var(--muted); font-size: 13px; text-transform: uppercase; letter-spacing: .03em; }
  .newkey { border: 2px solid var(--green); background: #f3fbf2; }
  .notice { padding: 10px 14px; border-radius: 6px; margin-bottom: 20px; }
  .notice.ok { background: #e7f6e5; border: 1px solid #b7e1b1; }
  .notice.err { background: #fdecea; border: 1px solid #f1b0aa; }
  .warn { color: var(--red); font-weight: 600; }
  ul, ol { padding-left: 22px; }
  li { margin: 4px 0; }
  .examples li { font-style: italic; }
  .small { font-size: 13px; }
  fieldset { border: 1px solid var(--line); border-radius: 6px; padding: 10px 14px; margin: 12px 0; }
  legend { font-weight: 600; padding: 0 4px; }
  label.choice { display: block; margin: 4px 0; }
  .projects { max-height: 220px; overflow-y: auto; margin: 6px 0 0 24px; }
  select { font: inherit; padding: 6px 10px; border: 1px solid var(--line); border-radius: 6px; background: #fff; }
  .scroll { overflow-x: auto; }
  .ok-mark { color: var(--green); font-weight: 600; }
  .err-mark { color: var(--red); font-weight: 600; }
  tr.failed { background: #fff8f7; }
  table.usage td { vertical-align: top; font-size: 14px; }
  @media (max-width: 640px) { table.keys th:nth-child(3), table.keys td:nth-child(3), table.keys th:nth-child(4), table.keys td:nth-child(4) { display: none; } }
</style>
</head>
<body>
<header>
  <strong>Overleaf × KI-Assistenten</strong>
  <span>${escapeHtml(name || user.email)} ·${user.isAdmin ? ' <a href="/mcp/admin/users">Alle Nutzer</a> ·' : ''} <a href="/project">Zurück zu Overleaf</a></span>
</header>
<main>
  <h1>Claude und ChatGPT mit Overleaf verbinden</h1>
  <p class="muted">Mit einem persönlichen Schlüssel kann ein KI-Assistent deine Overleaf-Projekte lesen, bearbeiten
  und kompilieren – mit denselben Rechten wie du. Das geht in claude.ai, ChatGPT, Claude Code und anderen
  Programmen, die MCP unterstützen.</p>

  ${message ? `<div class="notice ok">${escapeHtml(message)}</div>` : ''}
  ${error ? `<div class="notice err">${escapeHtml(error)}</div>` : ''}

  ${
    newKey
      ? `<section class="newkey">
    <h2>Dein neuer Schlüssel</h2>
    ${copyField(newKey, 'Schlüssel')}
    <p class="warn">Er wird nur jetzt angezeigt. Richte die Verbindung gleich ein (Schritt 2 unten) –
    die Anleitungen enthalten ihn schon.</p>
  </section>`
      : ''
  }

  <section>
    <h2><span class="step">1</span>Schlüssel erstellen</h2>
    <p>Erstelle einen Schlüssel pro Gerät oder Programm. So kannst du einzelne später widerrufen.
    Gib einem Schlüssel nur so viel, wie der Assistent braucht.</p>
    <form method="post" action="${PAGE_PATH}" class="create">
      <input type="hidden" name="form_token" value="${token}">
      <div class="row">
        <input type="text" name="name" maxlength="${MAX_NAME_LENGTH}" placeholder="Name, z. B. ChatGPT oder claude.ai" aria-label="Name des Schlüssels" required>
      </div>
      <fieldset>
        <legend>Was darf der Assistent?</legend>
        <label class="choice"><input type="radio" name="access" value="write" checked> Lesen und ändern</label>
        <label class="choice"><input type="radio" name="access" value="read"> Nur lesen <span class="muted small">(lesen, suchen, kompilieren, PDF ansehen – nichts ändern)</span></label>
      </fieldset>
      <fieldset>
        <legend>Welche Projekte?</legend>
        <label class="choice"><input type="radio" name="scope" value="all" checked> Alle meine Projekte, auch künftige</label>
        <label class="choice"><input type="radio" name="scope" value="some"> Nur die ausgewählten:</label>
        <div class="projects">${projectChoices}</div>
      </fieldset>
      <fieldset>
        <legend>Wie lange?</legend>
        <label>Gültig <select name="expires">${expiryOptions}</select></label>
      </fieldset>
      <button type="submit" class="primary">Schlüssel erstellen</button>
    </form>
  </section>

  <section>
    <h2><span class="step">2</span>Verbinden</h2>
    <h3>In claude.ai (Browser, Desktop- und Handy-App)</h3>
    ${claudeAi}
    <h3>In ChatGPT</h3>
    ${chatGpt}
    <h3>In Claude Code (Terminal)</h3>
    <p>Diesen Befehl einmal ausführen:</p>
    ${newKey ? copyField(claudeCode, 'Befehl') : `<p><code>${escapeHtml(claudeCode)}</code></p>`}
    ${newKey ? '' : '<p class="muted">Erstelle zuerst einen Schlüssel, dann steht er hier schon eingesetzt.</p>'}
  </section>

  <section>
    <h2><span class="step">3</span>Ausprobieren</h2>
    <p>Bitte Claude oder ChatGPT zum Beispiel:</p>
    <ul class="examples">
      <li>„Zeig mir meine Overleaf-Projekte.“</li>
      <li>„Lies die Einleitung meines Papers und schlag Kürzungen vor.“</li>
      <li>„Kompiliere das Projekt und behebe die Fehler.“</li>
    </ul>
    <p class="muted">Änderungen erscheinen sofort für alle, die das Projekt gerade offen haben, wie bei einer
    Person, die mitschreibt. Im Versionsverlauf stehen sie als „via Git“.</p>
  </section>

  <section>
    <h2>Deine Schlüssel</h2>
    <div class="scroll"><table class="keys">
      <thead><tr><th>Name</th><th>Erkennung</th><th>Erstellt</th><th>Zuletzt benutzt</th><th>Rechte</th><th></th></tr></thead>
      <tbody>${keyRows}</tbody>
    </table></div>
    <p class="muted">Höchstens ${MAX_KEYS_PER_USER} Schlüssel. Ein widerrufener Schlüssel funktioniert sofort nicht mehr.</p>
    ${serverToken ? `<p class="muted">Der <strong>Server-Token</strong> gehört zur Installation und arbeitet mit deinem Konto.
    Er steht in <code>config/overleaf-mcp.env</code> (<code>MCP_TOKEN</code>) und lässt sich nur dort ändern; danach
    <code>bin/docker-compose up -d --force-recreate overleaf-mcp</code> im Toolkit-Ordner. Für den Alltag sind
    persönliche Schlüssel besser, weil du sie hier einzeln widerrufen kannst.
    „Zuletzt benutzt“ zählt erst seit dem letzten Neustart des Servers.</p>` : ''}
  </section>

  <section>
    <h2>Was deine Assistenten getan haben</h2>
    ${
      usageDays
        ? `<p class="muted">Die letzten Aufrufe über deine Schlüssel. Gespeichert werden Zeit, Schlüssel, Aktion,
    Projekt und Dateiname, keine Inhalte. Einträge werden nach ${usageDays} Tagen gelöscht.
    Siehst du hier etwas, das du nicht warst, widerrufe den Schlüssel.</p>
    ${usageTable(usage, config)}`
        : '<p class="muted">Auf diesem Server ist das Protokoll abgeschaltet.</p>'
    }
  </section>

  <section>
    <h2>Gut zu wissen</h2>
    <ul>
      <li>Ein Schlüssel mit „Lesen und ändern“ für alle Projekte ist so viel wert wie dein Passwort: Wer ihn hat,
      kann deine Projekte lesen, ändern und Dateien löschen. Gib ihn nicht weiter. Hast du ihn verloren oder
      versehentlich geteilt, widerrufe ihn hier.</li>
      <li>Ein Schlüssel „Nur lesen“ zeigt dem Assistenten keine Werkzeuge zum Ändern, und der Server lehnt Änderungen
      damit auch sonst ab. Ein Schlüssel für ausgewählte Projekte sieht nur diese und kann keine neuen anlegen.</li>
      <li>Der Assistent sieht deine eigenen Projekte und die, die mit dir geteilt sind. Wo du nur lesen darfst, kann auch er nur lesen.</li>
      <li>Archivierte und gelöschte Projekte zeigt er nur auf Nachfrage.</li>
      <li>Andere MCP-Programme verbinden sich mit <code>${escapeHtml(base)}/mcp</code> (Streamable HTTP) und dem Header
      <code>Authorization: Bearer &lt;Schlüssel&gt;</code>, oder mit der Adresse samt Schlüssel wie oben.</li>
    </ul>
  </section>
</main>
${sourceFooter(config.sourceUrl)}
<script nonce="${nonce}">
  document.querySelectorAll('[data-copy]').forEach(function (button) {
    button.addEventListener('click', function () {
      navigator.clipboard.writeText(button.dataset.copy).then(function () {
        var label = button.textContent
        button.textContent = 'Kopiert'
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
      if (!confirm('Diesen Schlüssel widerrufen? Verbindungen, die ihn nutzen, hören sofort auf zu funktionieren.')) {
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
    if (projectIds.length !== chosen.length) throw new KeyError('Eines der Projekte gibt es nicht mehr. Lade die Seite neu.')
  }
  return { readOnly, projectIds, expiresInDays }
}

export function keysRouter({ config, overleaf, keyStore, usageLog, serverTokenInfo }) {
  const router = express.Router()
  router.use(express.urlencoded({ extended: false, limit: '10kb' }))

  // Every route needs a logged-in Overleaf user
  router.use(async (req, res, next) => {
    try {
      const user = await overleafUserFromSession(req, config, overleaf)
      if (!user) {
        if (req.method === 'GET') return res.redirect(302, `/login?redir=${encodeURIComponent(PAGE_PATH)}`)
        return res.status(401).send('Not logged in to Overleaf')
      }
      req.overleafUser = user
      next()
    } catch {
      res.status(502).send('Overleaf is not reachable right now. Try again in a moment.')
    }
  })

  async function show(req, res, extra = {}) {
    const nonce = randomBytes(16).toString('base64')
    const userId = req.overleafUser._id
    const [keys, projects, usage] = await Promise.all([
      keyStore.list(userId),
      overleaf.forUser(userId).listProjects(),
      usageLog?.enabled ? usageLog.list({ userId, limit: 50 }) : [],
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
    const message = req.query.revoked === '1' ? 'Schlüssel widerrufen.' : undefined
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

  return router
}
