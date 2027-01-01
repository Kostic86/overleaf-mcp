// Configuration from environment variables.

function required(name) {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`)
  }
  return value
}

import { sourceUrl } from './source.js'
import { languageSetting } from './i18n.js'
import { notifySettings } from './notify.js'

function guestUrl(value) {
  if (!value) return null
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('GUEST_URL must be a URL, e.g. https://example.org/about-ai')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('GUEST_URL must start with https:// or http://')
  }
  return url.href
}

function trimSlash(url) {
  return url.replace(/\/+$/, '')
}

function logDays(name, fallback) {
  const value = process.env[name]
  if (value === undefined || value === '') return fallback
  const days = Number(value)
  if (!Number.isInteger(days) || days < 0) throw new Error(`${name} must be a whole number of days (0 = off)`)
  return days
}

function perMinute(name, fallback) {
  const value = process.env[name]
  if (value === undefined || value === '') return fallback
  const limit = Number(value)
  if (!Number.isInteger(limit) || limit < 0) throw new Error(`${name} must be a whole number of calls per minute (0 = no limit)`)
  return limit
}

export function loadConfig() {
  const token = required('MCP_TOKEN')
  if (token.length < 32) {
    throw new Error('MCP_TOKEN must be at least 32 characters long')
  }
  return {
    // MCP server
    host: process.env.HOST || '0.0.0.0',
    port: Number(process.env.PORT || 8090),
    token,
    // Public base URL under which /mcp is reachable, used for download
    // links, e.g. https://tex.example.org (no /mcp at the end)
    publicUrl: process.env.PUBLIC_URL ? trimSlash(process.env.PUBLIC_URL) : null,
    // Allow the token as last path segment (/mcp/<token>) for clients that
    // cannot send an Authorization header.
    allowTokenInPath: process.env.ALLOW_TOKEN_IN_PATH === 'true',
    // Let everybody with an Overleaf account create personal keys at
    // /mcp/keys. Each key acts as the user who created it.
    userKeys: process.env.USER_KEYS !== 'false',
    // Checks, Zotero import and templates in the browser at /mcp/tools
    webTools: process.env.WEB_TOOLS !== 'false',
    // Page at /mcp/admin/users listing all Overleaf accounts, for Overleaf
    // admins only
    adminPage: process.env.ADMIN_PAGE !== 'false',
    // Days to keep the log of tool calls (who, when, which tool and
    // project; no contents). 0 turns the log off.
    usageLogDays: logDays('USAGE_LOG_DAYS', 90),
    // Days to keep the log of what admins did on the admin pages
    adminLogDays: logDays('ADMIN_LOG_DAYS', 365),
    // Repository the pages link to as the source code (AGPL). Point it at
    // your own repository if you run a changed version.
    sourceUrl: sourceUrl(process.env.SOURCE_URL),
    // Where visitors who are not logged in go when they click the menu entry
    // (/mcp/tools), e.g. a page that explains the server. Empty: Overleaf login.
    guestUrl: guestUrl(process.env.GUEST_URL),
    // Language of the web pages: auto (each browser's language, German or
    // English, English otherwise), de or en
    uiLanguage: languageSetting(process.env.UI_LANGUAGE),
    // Tool calls and compiles per minute that each key may make; 0 = no
    // limit. Stops assistants that are stuck in a loop.
    callsPerMinute: perMinute('RATE_LIMIT', 60),
    compilesPerMinute: perMinute('COMPILE_LIMIT', 10),
    // Zotero: people store their own Zotero key on /mcp/keys and assistants
    // can take references from their libraries
    zotero: process.env.ZOTERO !== 'false',
    zoteroUrl: trimSlash(process.env.ZOTERO_API_URL || 'https://api.zotero.org'),
    // Where to tell admins about problems (NOTIFY_EMAIL, NOTIFY_NTFY,
    // NOTIFY_WEBHOOK) and in which language: de or en
    notify: notifySettings(process.env),
    notifyLanguage: [languageSetting(process.env.NOTIFY_LANGUAGE), languageSetting(process.env.UI_LANGUAGE), 'en'].find(l => l !== 'auto'),
    // Time zone for dates on the /mcp/keys page
    displayTimeZone: process.env.DISPLAY_TIMEZONE || 'Europe/Berlin',

    // The Overleaf account that MCP_TOKEN acts as. MCP_TOKEN also signs
    // download links and the forms on /mcp/keys.
    userEmail: required('OVERLEAF_USER_EMAIL').toLowerCase(),

    // Overleaf internals. The defaults match the Overleaf Toolkit when this
    // container shares the network namespace of the sharelatex container.
    mongoUrl: process.env.MONGO_URL || 'mongodb://mongo/sharelatex',
    webUrl: trimSlash(process.env.WEB_URL || 'http://127.0.0.1:3000'),
    // Overleaf as browsers see it (the container's nginx), used to check
    // who is logged in on /mcp/keys
    webPublicUrl: trimSlash(process.env.WEB_PUBLIC_URL || 'http://127.0.0.1:80'),
    webApiUser: required('WEB_API_USER'),
    webApiPassword: required('WEB_API_PASSWORD'),
    docUpdaterUrl: trimSlash(
      process.env.DOCUPDATER_URL || 'http://127.0.0.1:3003'
    ),
    clsiUrl: trimSlash(process.env.CLSI_URL || 'http://127.0.0.1:3013'),
    clsiOutputUrl: trimSlash(
      process.env.CLSI_OUTPUT_URL || 'http://127.0.0.1:8080'
    ),
    projectHistoryUrl: trimSlash(process.env.PROJECT_HISTORY_URL || 'http://127.0.0.1:3054'),
    chatUrl: trimSlash(process.env.CHAT_URL || 'http://127.0.0.1:3010'),
    // Redis of the Overleaf Toolkit, for live notices to open editors. With
    // a password: redis://:PASSWORD@redis:6379
    redisUrl: process.env.REDIS_URL || 'redis://redis:6379',
    docstoreUrl: trimSlash(process.env.DOCSTORE_URL || 'http://127.0.0.1:3016'),
    // Status page: the toolkit's config/version (mounted by the override)
    // and the folder deploy/backup.sh writes to (mounted read-only)
    overleafVersionFile: process.env.OVERLEAF_VERSION_FILE || '/etc/overleaf-version',
    backupDir: process.env.BACKUP_DIR === undefined ? '/backups' : process.env.BACKUP_DIR,
    // Run the self-check after start and every 6 hours
    selfCheck: process.env.SELF_CHECK !== 'false',
    // Look once a day whether there is a newer Overleaf
    updateCheck: process.env.UPDATE_CHECK !== 'false',
    filestoreUrl: trimSlash(
      process.env.FILESTORE_URL || 'http://127.0.0.1:3009'
    ),

    compileTimeoutSeconds: Number(process.env.COMPILE_TIMEOUT || 240),
    // Name recorded as the source of new files in Overleaf
    updateSource: process.env.UPDATE_SOURCE || 'mcp',
    // Overleaf shows a "Document updated externally" dialog to everybody who
    // has a document open when it is changed over the internal HTTP API. It
    // suppresses that dialog only for updates from the git bridge, so by
    // default edits to existing documents are sent with that source.
    // Set to false to keep the dialog.
    suppressExternalNotice: process.env.SUPPRESS_EXTERNAL_UPDATE_NOTICE !== 'false',
    // edit_file and add_reference send their changes as operations, like the
    // editor, so that text others type at the same time is kept. Set to
    // false to write whole documents instead (as write_file does).
    otEdits: process.env.OT_EDITS !== 'false',
    // The editor has track changes (Server Pro, or the track-changes module
    // added to the Community Edition). Overleaf gives no way to find out.
    trackChanges: process.env.TRACK_CHANGES === 'true',
    // latexdiff for create_diff_pdf; the image installs it
    latexdiffCommand: process.env.LATEXDIFF || 'latexdiff',
    // pandoc for Word import and export: a container running
    // `pandoc server`, e.g. http://pandoc:3030. Off when empty.
    pandocUrl: process.env.PANDOC_URL ? trimSlash(process.env.PANDOC_URL) : null,
    pandocTimeoutSeconds: Number(process.env.PANDOC_TIMEOUT || 120),
  }
}
