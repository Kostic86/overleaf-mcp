// /mcp/keys: a page where people who are logged in to Overleaf create and
// revoke their personal keys and learn how to connect Claude, ChatGPT and
// other MCP clients.
//
// Login is checked by asking Overleaf itself: the browser sends its Overleaf
// session cookie to /mcp/keys too (same site), and the server forwards it to
// Overleaf's /user/emails. So this server needs no session secrets.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import express from 'express'
import { KeyError, MAX_KEYS_PER_USER, MAX_NAME_LENGTH } from './keys.js'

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

function renderPage({ req, config, user, keys, serverToken, newKey, message, error, nonce }) {
  const base = baseUrl(req, config)
  const token = formToken(config, user._id)
  const keyOrPlaceholder = newKey || 'DEIN-SCHLÜSSEL'
  const connectorUrl = `${base}/mcp/${keyOrPlaceholder}`
  const claudeCode = `claude mcp add --transport http overleaf ${base}/mcp --header "Authorization: Bearer ${keyOrPlaceholder}"`
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ')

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
    : serverToken ? '' : '<tr><td colspan="5" class="muted">Noch keine Schlüssel.</td></tr>')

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
  form.create { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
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
  @media (max-width: 640px) { th:nth-child(3), td:nth-child(3), th:nth-child(4), td:nth-child(4) { display: none; } }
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
    <p>Erstelle einen Schlüssel pro Gerät oder Programm. So kannst du einzelne später widerrufen.</p>
    <form method="post" action="${PAGE_PATH}" class="create">
      <input type="hidden" name="form_token" value="${token}">
      <input type="text" name="name" maxlength="${MAX_NAME_LENGTH}" placeholder="Name, z. B. ChatGPT oder claude.ai" aria-label="Name des Schlüssels" required>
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
    <table>
      <thead><tr><th>Name</th><th>Erkennung</th><th>Erstellt</th><th>Zuletzt benutzt</th><th></th></tr></thead>
      <tbody>${keyRows}</tbody>
    </table>
    <p class="muted">Höchstens ${MAX_KEYS_PER_USER} Schlüssel. Ein widerrufener Schlüssel funktioniert sofort nicht mehr.</p>
    ${serverToken ? `<p class="muted">Der <strong>Server-Token</strong> gehört zur Installation und arbeitet mit deinem Konto.
    Er steht in <code>config/overleaf-mcp.env</code> (<code>MCP_TOKEN</code>) und lässt sich nur dort ändern; danach
    <code>bin/docker-compose up -d --force-recreate overleaf-mcp</code> im Toolkit-Ordner. Für den Alltag sind
    persönliche Schlüssel besser, weil du sie hier einzeln widerrufen kannst.
    „Zuletzt benutzt“ zählt erst seit dem letzten Neustart des Servers.</p>` : ''}
  </section>

  <section>
    <h2>Gut zu wissen</h2>
    <ul>
      <li>Ein Schlüssel ist so viel wert wie dein Passwort: Wer ihn hat, kann deine Projekte lesen, ändern und Dateien löschen.
      Gib ihn nicht weiter. Hast du ihn verloren oder versehentlich geteilt, widerrufe ihn hier.</li>
      <li>Der Assistent sieht deine eigenen Projekte und die, die mit dir geteilt sind. Wo du nur lesen darfst, kann auch er nur lesen.</li>
      <li>Archivierte und gelöschte Projekte zeigt er nur auf Nachfrage.</li>
      <li>Andere MCP-Programme verbinden sich mit <code>${escapeHtml(base)}/mcp</code> (Streamable HTTP) und dem Header
      <code>Authorization: Bearer &lt;Schlüssel&gt;</code>, oder mit der Adresse samt Schlüssel wie oben.</li>
    </ul>
  </section>
</main>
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

export function keysRouter({ config, overleaf, keyStore, serverTokenInfo }) {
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
    const keys = await keyStore.list(req.overleafUser._id)
    const serverToken = serverTokenInfo?.(req.overleafUser._id) || null
    sendPage(res, renderPage({ req, config, user: req.overleafUser, keys, serverToken, nonce, ...extra }), nonce, extra.status)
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
      const newKey = await keyStore.create(req.overleafUser._id, req.body.name)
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
