// /mcp/tools: checking and filling the bibliography, linting, taking works
// from Zotero and starting from templates, in the browser and without an
// assistant. Uses the same code as the MCP tools, with the rights of the
// person who is logged in to Overleaf.

import { randomBytes } from 'node:crypto'
import express from 'express'
import { displayName, shell } from './adminPage.js'
import { escapeHtml, formToken, formTokenValid, formatDate, requireOverleafUser, sameOrigin, sendPage } from './keysPage.js'
import { offeredAreas, pageHeader } from './header.js'
import { OverleafError, WRITE_LEVELS } from './overleaf.js'
import { bibliographyReport, registerReferenceTools } from './referenceTools.js'
import { lintProject } from './lintTools.js'
import { registerTools } from './tools.js'
import { projectBibliography, registerZoteroTools } from './zoteroTools.js'
import { ZoteroClient, ZoteroError, describeItem } from './zotero.js'
import { N, t } from './i18n.js'

const BASE = '/mcp/tools'
const MAX_SHOWN = 50
const ZOTERO_SHOWN = 50
// For "only missing" the page looks further into Zotero than it shows
const ZOTERO_COMPARED = 1000

const PAGES = [
  { key: 'bibliography', label: N('Literatur prüfen') },
  { key: 'lint', label: N('LaTeX prüfen') },
  { key: 'zotero', label: N('Zotero') },
  { key: 'templates', label: N('Vorlagen') },
]

// The entity keeps the backslash out of the translation keys
const LINT_TEXTS = {
  'unclosed-environment': N('<code>&#92;begin</code> und <code>&#92;end</code> passen nicht zusammen'),
  'unbalanced-braces': N('Eine geschweifte Klammer fehlt oder ist zu viel'),
  'unclosed-math': N('Eine Formel wird vor dem Ende des Absatzes nicht geschlossen'),
  'undefined-reference': N('Verweis auf ein <code>&#92;label</code>, das es nicht gibt'),
  'duplicate-label': N('Dasselbe <code>&#92;label</code> ist mehrfach vergeben'),
  'missing-file': N('Eine eingebundene Datei fehlt im Projekt'),
  'label-before-caption': N('<code>&#92;label</code> steht vor <code>&#92;caption</code>, der Verweis zeigt dann die falsche Nummer'),
  'obsolete-command': N('Veralteter Befehl'),
  'obsolete-package': N('Veraltetes Paket'),
  'display-dollars': N('<code>$$ … $$</code> hat falsche Abstände, besser <code>&#92;[ … &#92;]</code>'),
  'math-function': N('Funktionsname wird wie einzelne Variablen gesetzt, besser mit Backslash'),
  'straight-quotes': N('Gerade Anführungszeichen'),
  'missing-tie': N('Vor dem Verweis kann umbrochen werden, besser <code>~</code> statt Leerzeichen'),
  'ellipsis': N('Drei Punkte, besser <code>&#92;dots</code>'),
  'number-range': N('Bereiche brauchen einen Halbgeviertstrich: <code>3--5</code>'),
  'space-before-punctuation': N('Leerzeichen vor Satzzeichen oder Fußnote'),
  'abbreviation-space': N('Abstand in oder nach einer Abkürzung'),
}
const SEVERITIES = { error: N('Fehler'), warning: N('Warnung'), style: N('Stil') }

// What the tools answer → what the page says
const STATUS = {
  added: N('übernommen'),
  completed: N('ergänzt'),
  'already in the file': N('schon in der Datei'),
  'nothing to add': N('nichts zu ergänzen'),
  'has no DOI': N('hat keine DOI'),
  'not found': N('nicht gefunden'),
  failed: N('nicht geklappt'),
  'skipped: the DOI belongs to another title': N('übersprungen, die DOI gehört zu einem anderen Titel'),
}
const statusText = status => (STATUS[status] ? t(STATUS[status]) : status)

/** An error message from a tool, for the person. */
class ToolError extends Error {}

/** Call the handlers of MCP tools directly: (name, args) → parsed answer. */
export function toolbox(...registrations) {
  const handlers = new Map()
  const server = { registerTool: (name, definition, handler) => handlers.set(name, handler) }
  for (const register of registrations) register(server)
  return async (name, args) => {
    const result = await handlers.get(name)(args)
    const text = result.content[0].text
    if (result.isError) throw new ToolError(text)
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
}

// ---------------------------------------------------------------------
// Pieces of the pages
// ---------------------------------------------------------------------

const code = value => `<code>${escapeHtml(value)}</code>`

/** Choice of the project to look at; read-only ones only where that is enough. */
function projectPicker(page, projects, chosen, { writable = false } = {}) {
  const list = writable ? projects.filter(p => WRITE_LEVELS.has(p.access)) : projects
  if (!list.length) return `<p class="muted">${t('Du hast noch keine passenden Projekte.')}</p>`
  return `<form method="get" action="${BASE}/${page}" class="pick">
      <label>${t('Projekt')} <select name="project" id="project" required>
        <option value="">${t('Projekt auswählen')}</option>
        ${list.map(p => `<option value="${escapeHtml(p.id)}"${p.id === chosen ? ' selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
      </select></label>
      <button type="submit" class="primary">${page === 'zotero' ? t('Weiter') : t('Prüfen')}</button>
    </form>`
}

/** One kind of finding: heading with number, explanation, list. */
function result(title, explanation, items, total = items.length) {
  if (!total) return ''
  const shown = items.slice(0, MAX_SHOWN)
  return `<div class="result">
    <h3>${title} <span class="badge muted">${total}</span></h3>
    ${explanation ? `<p class="muted">${explanation}</p>` : ''}
    <ul>${shown.map(x => `<li>${x}</li>`).join('')}</ul>
    ${total > shown.length ? `<p class="small">${t('und {n} weitere', { n: total - shown.length })}</p>` : ''}
  </div>`
}

/** "author, journal or journaltitle" with the page's word for "or". */
const fieldNames = missing => missing.map(m => escapeHtml(m).replace(' or ', ` ${t('oder')} `)).join(', ')

export function bibliographyResults(report) {
  const at = places => `<span class="muted">${places.map(escapeHtml).join(', ')}</span>`
  const parts = [
    result(
      t('Zitate ohne Eintrag'),
      report.unknownSources
        ? t('Im PDF steht dort ein Fragezeichen. Das Dokument lädt auch eine Quelle, die hier nicht geprüft werden kann, vielleicht steht der Eintrag dort.')
        : t('Im PDF steht dort ein Fragezeichen.'),
      report.undefinedCitations.map(
        c => `${code(c.key)} ${at(c.usedAt)}${c.similar ? ` · ${t('gemeint vielleicht {keys}', { keys: c.similar.map(code).join(', ') })}` : c.hint ? ` · ${t('steht in einer Datei, die kein Dokument lädt')}` : ''}`
      )
    ),
    result(t('Fehlende Literaturdateien'), t('Das Dokument lädt eine .bib-Datei, die es im Projekt nicht gibt.'), report.missingBibFiles.map(f => `${code(f.file)} ${at([f.at])}`)),
    result(t('Schreibfehler in der .bib-Datei'), t('Meist fehlt ein Komma oder eine Klammer. Folgende Einträge können dadurch verloren gehen.'), report.syntaxProblems.map(p => `${p.key ? code(p.key) : ''} ${at([p.at])} · ${escapeHtml(p.problem)}`)),
    result(t('Doppelte Schlüssel'), t('Nur einer der Einträge wird benutzt.'), report.duplicateKeys.map(d => `${code(d.key)} ${at(d.at)}`)),
    result(t('Wahrscheinlich dasselbe Werk'), t('Gleiche DOI oder gleicher Titel unter verschiedenen Schlüsseln.'), report.possibleDuplicates.map(d => `${d.keys.map(code).join(' = ')} ${at(d.at)}`)),
    result(t('Fehlende Angaben'), t('Pflichtfelder für diese Art von Eintrag.'), report.incomplete.map(i => `${code(i.key)} ${at([i.at])} · ${t('fehlt: {fields}', { fields: fieldNames(i.missing) })}`)),
    result(t('Unbekannte Eintragsarten'), t('Vielleicht ein Tippfehler, zum Beispiel <code>@artcile</code>.'), report.unknownTypes.map(u => `${code(u.key)} ${at([u.at])} · ${code(`@${u.type}`)}`)),
    result(t('Nie zitiert'), t('Stört nicht, kann aber weg, wenn du die Datei aufräumen willst.'), report.unused.map(u => `${code(u.key)} ${at([u.at])}`)),
  ].join('')
  if (!report.bibFiles.length && !report.counts.entries && !report.counts.citedKeys) return `<p>${t('In diesem Projekt gibt es weder Zitate noch Literatureinträge.')}</p>`
  return `<p>${t('Einträge: {entries}, zitierte Schlüssel: {cited}', { entries: report.counts.entries, cited: report.counts.citedKeys })}</p>${
    parts || `<div class="notice ok">${t('Keine Probleme gefunden.')}</div>`
  }`
}

export function lintResults(findings, fileCount) {
  if (!findings.length) return `<div class="notice ok">${t('Keine Probleme gefunden.')} ${t('Geprüfte LaTeX-Dateien: {n}', { n: fileCount })}</div>`
  const byRule = new Map()
  for (const f of findings) byRule.set(f.rule, [...(byRule.get(f.rule) || []), f])
  return `<p>${t('Geprüfte LaTeX-Dateien: {n}', { n: fileCount })}</p>${[...byRule]
    .map(([rule, list]) => {
      const cls = { error: 'err', warning: 'warn', style: 'muted' }[list[0].severity]
      return result(
        `<span class="badge ${cls}">${t(SEVERITIES[list[0].severity])}</span> ${t(LINT_TEXTS[rule] || rule)}`,
        '',
        list.map(f => `<span class="muted">${escapeHtml(`${f.file}:${f.line}`)}</span>${f.detail ? ` ${code(f.detail)}` : ''}`)
      )
    })
    .join('')}`
}

/** What a changing tool did, one line per entry. */
function changes(results) {
  return `<ul>${results
    .map(r => {
      const name = r.key || r.item
      const extra = [r.title && escapeHtml(r.title), r.added && escapeHtml(r.added.join(', ')), r.doiTitle && escapeHtml(r.doiTitle), r.error && escapeHtml(r.error)].filter(Boolean)
      return `<li>${code(name)} ${escapeHtml(statusText(r.status))}${extra.length ? `: ${extra.join(' · ')}` : ''}</li>`
    })
    .join('')}</ul>`
}

/** Green if something changed or nothing had to, yellow if it did not work out. */
const toneOf = results => (results.every(r => ['added', 'completed', 'already in the file', 'nothing to add'].includes(r.status)) ? 'ok' : 'warn')

// ---------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------

export function toolsRouter({ config, overleaf, zotero, templates, limiter }) {
  const router = express.Router()
  router.use(express.urlencoded({ extended: false, limit: '30kb', parameterLimit: 500 }))
  router.use(requireOverleafUser(config, overleaf, BASE, config.guestUrl))

  const pages = PAGES.filter(p => p.key !== 'zotero' || zotero)

  function send(req, res, { page, project, body, message, tone = 'ok', error, status }) {
    const user = req.overleafUser
    const nonce = randomBytes(16).toString('base64')
    const current = pages.find(p => p.key === page)
    const sections = pages.map(p => ({
      // Stay with the chosen project when changing the page
      href: `${BASE}/${p.key}${project && p.key !== 'templates' ? `?project=${project}` : ''}`,
      label: t(p.label),
      current: p.key === page,
    }))
    const header = pageHeader({ area: 'tools', name: displayName(user), areas: offeredAreas(config, user), sections })
    const html = shell({
      title: `${t(current.label)} · ${t('Werkzeuge')}`,
      header,
      nonce,
      sourceUrl: config.sourceUrl,
      body: `<h1>${t(current.label)}</h1>
  ${message ? `<div class="notice ${tone}">${message}</div>` : ''}
  ${error ? `<div class="notice err">${escapeHtml(error)}</div>` : ''}
  ${body}`,
    })
    sendPage(res, html, nonce, status)
  }

  const hidden = (req, fields = {}) =>
    [['form_token', formToken(config, req.overleafUser._id)], ...Object.entries(fields)]
      .filter(([, value]) => value)
      .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
      .join('')

  const scopedFor = req => overleaf.forUser(req.overleafUser._id)
  const projectIn = value => (/^[0-9a-f]{24}$/.test(String(value || '')) ? String(value) : null)
  const openLink = project => `<a class="button" href="/project/${project._id}" target="_blank" rel="noopener">${t('Projekt öffnen')}</a>`

  /** Forms must come from here, and nobody may keep the server busy. */
  function allow(req, res, page) {
    if (req.method === 'POST' && (!sameOrigin(req, config) || !formTokenValid(config, req.overleafUser._id, req.body?.form_token))) {
      res.status(403).send(t('Formular abgelaufen oder von einer anderen Seite gesendet. Lade die Seite neu.'))
      return false
    }
    const exceeded = limiter?.take(`web:${req.overleafUser._id}`, 'web')
    if (!exceeded) return true
    send(req, res, { page, body: '', status: 429, error: t('Das waren viele Anfragen in kurzer Zeit. Versuch es in {n} Sekunden noch einmal.', { n: exceeded.retryAfterSeconds }) })
    return false
  }

  /** Show expected errors on the page instead of as a server error. */
  const guarded = (page, fn) => async (req, res) => {
    if (!allow(req, res, page)) return
    try {
      await fn(req, res)
    } catch (err) {
      if (!(err instanceof OverleafError || err instanceof ToolError)) throw err
      const projects = await scopedFor(req).listProjects()
      const body = page === 'templates' ? '' : `<section>${projectPicker(page, projects, null, { writable: page === 'zotero' })}</section>`
      send(req, res, { page, body, error: err.message, status: 400 })
    }
  }

  router.get('/', (req, res) => res.redirect(302, `${BASE}/bibliography`))

  // ---- Bibliography --------------------------------------------------

  async function showBibliography(req, res, projectId, message, tone) {
    const scoped = scopedFor(req)
    const projects = await scoped.listProjects()
    const intro = `<p class="muted">${t('Findet Zitate ohne Eintrag, doppelte und unvollständige Einträge. Ohne KI, am Projekt ändert sich dabei nichts.')}<br>${t('Als Zitat zählen Befehle wie <code>&#92;cite</code> oder <code>&#92;parencite</code>, auch selbst definierte. Von Hand getippte Verweise wie „Müller (2020)“ erkennt die Prüfung nicht.')}</p>`
    let results = ''
    if (projectId) {
      const project = await scoped.getProject(projectId)
      const report = await bibliographyReport(scoped, project)
      const fillable = report.incomplete.filter(i => i.doi).length
      const mayWrite = WRITE_LEVELS.has(project._access)
      results = `<section><h2>${escapeHtml(project.name)}</h2>
        <div class="tools">${openLink(project)}${
          fillable && mayWrite
            ? `<form method="post" action="${BASE}/bibliography/complete" class="inline">${hidden(req, { project: projectId })}<button type="submit" class="primary">${t('Fehlende Angaben über die DOI ergänzen ({n})', { n: fillable })}</button></form>`
            : ''
        }</div>
        ${bibliographyResults(report)}</section>`
    }
    send(req, res, { page: 'bibliography', project: projectId, message, tone, body: `${intro}<section>${projectPicker('bibliography', projects, projectId)}</section>${results}` })
  }

  router.get('/bibliography', guarded('bibliography', (req, res) => showBibliography(req, res, projectIn(req.query.project))))

  router.post(
    '/bibliography/complete',
    guarded('bibliography', async (req, res) => {
      const projectId = projectIn(req.body.project)
      const call = toolbox(server => registerReferenceTools(server, scopedFor(req)))
      const done = await call('complete_references', { project: projectId || '' })
      const message = done.results ? `${changes(done.results)}${done.more ? `<p>${t('Es gibt noch mehr. Klick den Knopf einfach noch einmal.')}</p>` : ''}` : t('Es gab nichts zu ergänzen.')
      await showBibliography(req, res, projectId, message, toneOf(done.results || []))
    })
  )

  // ---- Lint ----------------------------------------------------------

  router.get(
    '/lint',
    guarded('lint', async (req, res) => {
      const scoped = scopedFor(req)
      const projectId = projectIn(req.query.project)
      const projects = await scoped.listProjects()
      const intro = `<p class="muted">${t('Findet häufige Fehler im Quelltext, ohne zu kompilieren: Verweise ins Leere, fehlende Dateien, offene Umgebungen, veraltete Befehle und Typografie. „Stil“ sind nur Vorschläge.')}</p>`
      let results = ''
      if (projectId) {
        const project = await scoped.getProject(projectId)
        const { findings, files } = await lintProject(scoped, project)
        results = `<section><h2>${escapeHtml(project.name)}</h2><div class="tools">${openLink(project)}</div>${lintResults(findings, files.length)}</section>`
      }
      send(req, res, { page: 'lint', project: projectId, body: `${intro}<section>${projectPicker('lint', projects, projectId)}</section>${results}` })
    })
  )

  // ---- Zotero --------------------------------------------------------

  async function showZotero(req, res, { projectId, library = '', collection = '', query = '', show = '', message, tone }) {
    const scoped = scopedFor(req)
    const intro = `<p class="muted">${t('Übernimmt Werke aus deinem Zotero in die <code>.bib</code>-Datei eines Projekts. Was schon drinsteht, ist markiert und wird übersprungen.')}</p>`
    const account = await zotero.get(req.overleafUser._id)
    if (!account?.apiKey) {
      const connect = config.userKeys !== false ? `<a class="button" href="/mcp/keys#zotero">${t('Zotero verbinden')}</a>` : ''
      return send(req, res, { page: 'zotero', project: projectId, body: `${intro}<section><p>${t('Dein Zotero ist noch nicht verbunden.')}</p>${connect}</section>` })
    }
    const projects = await scoped.listProjects()
    let body = `${intro}<section>${projectPicker('zotero', projects, projectId, { writable: true })}</section>`
    if (projectId) {
      const project = await scoped.getProject(projectId, { write: true })
      const client = new ZoteroClient({ apiKey: account.apiKey, zoteroUserId: account.zoteroUserId, baseUrl: config.zoteroUrl })
      const libraries = await client.libraries()
      const lib = libraries.find(l => String(l.group || '') === library) || libraries[0]
      const collections = await client.collections(lib)
      const within = collections.find(c => c.key === collection)
      const known = await projectBibliography(scoped, project)
      const onlyMissing = show === 'missing'
      let works
      let shownNote = ''
      if (onlyMissing) {
        const { items, total, complete } = await client.works(lib, { collection: within, query, max: ZOTERO_COMPARED })
        const missing = items.filter(item => !known.find(item))
        works = missing.slice(0, ZOTERO_SHOWN).map(item => ({ ...describeItem(item), entry: null }))
        shownNote = `${t('{missing} von {checked} Werken fehlen im Projekt.', { missing: missing.length, checked: items.length })}${
          !complete ? ` ${t('Verglichen wurden die {n} zuletzt geänderten von {total}. Mit der Suche findest du ältere.', { n: items.length, total })}` : ''
        }${missing.length > works.length ? ` ${t('Hier stehen die ersten {n}.', { n: works.length })}` : ''}`
      } else {
        const { items, total } = await client.search(lib, { query, collection: within, limit: ZOTERO_SHOWN })
        works = items.map(item => ({ ...describeItem(item), entry: known.find(item) }))
        const present = works.filter(w => w.entry).length
        shownNote = [
          present ? t('Schon im Projekt: {n} von {shown}.', { n: present, shown: works.length }) : works.length ? t('Keins der angezeigten Werke ist schon im Projekt.') : '',
          total > works.length ? t('Die neuesten {n} von {total}. Mit der Suche findest du ältere.', { n: works.length, total }) : '',
        ]
          .filter(Boolean)
          .join(' ')
      }
      const bibs = scoped.tree(project).filter(e => e.type === 'doc' && e.path.endsWith('.bib'))
      const option = (value, label, on) => `<option value="${escapeHtml(value)}"${on ? ' selected' : ''}>${escapeHtml(label)}</option>`
      const importFields = hidden(req, { project: projectId, library: lib.group ? String(lib.group) : '', collection: within?.key, q: query, show: onlyMissing ? 'missing' : '' })
      const bibChoice = bibs.length > 1 ? `<label>${t('In diese Datei')} <select name="bib_file">${bibs.map(b => option(b.path, b.path)).join('')}</select></label>` : ''
      body += `<section>
        <form method="get" action="${BASE}/zotero" class="pick"><input type="hidden" name="project" value="${projectId}">
          <label>${t('Bibliothek')} <select name="library">${libraries.map(l => option(l.group || '', l.group ? l.name : t('Meine Bibliothek'), l === lib)).join('')}</select></label>
          <label>${t('Sammlung')} <select name="collection">${option('', t('Alle'), !within)}${collections.map(c => option(c.key, c.path, c === within)).join('')}</select></label>
          <label>${t('Suche')} <input type="search" name="q" value="${escapeHtml(query)}" placeholder="${t('Titel, Name oder Jahr')}"></label>
          <label>${t('Zeigen')} <select name="show">${option('', t('Alle Werke'), !onlyMissing)}${option('missing', t('Nur was im Projekt fehlt'), onlyMissing)}</select></label>
          <button type="submit">${t('Anzeigen')}</button>
        </form>
        ${shownNote ? `<p class="small mt">${shownNote}</p>` : ''}
        ${
          works.length
            ? `<form method="post" action="${BASE}/zotero/import" class="mt">${importFields}
          <div class="scroll"><table><thead><tr><th></th><th>${t('Titel')}</th><th>${t('Von')}</th><th>${t('Jahr')}</th></tr></thead><tbody>${works
            .map(
              w => `<tr${w.entry ? ' class="muted"' : ''}><td class="check"><input type="checkbox" name="items" value="${escapeHtml(w.key)}" id="z-${escapeHtml(w.key)}"${
                w.entry ? ` disabled title="${t('Schon im Projekt')}"` : ''
              }></td><td><label for="z-${escapeHtml(w.key)}">${escapeHtml(w.title)}</label>${
                w.entry ? ` <span class="badge active" title="${escapeHtml(w.entry.file)}">${t('im Projekt als {key}', { key: `<code>${escapeHtml(w.entry.key)}</code>` })}</span>` : ''
              }</td><td>${escapeHtml(w.creators || '')}</td><td>${escapeHtml(w.year || '')}</td></tr>`
            )
            .join('')}</tbody></table></div>

          <div class="tools mt">${bibChoice}<button type="submit" class="primary">${t('Ausgewählte übernehmen')}</button>${
            within ? `<button type="submit" name="all" value="1">${t('Ganze Sammlung übernehmen')}</button>` : ''
          }</div>
        </form>`
            : `<p class="muted mt">${onlyMissing ? t('Hier fehlt nichts, alles ist schon im Projekt.') : t('Nichts gefunden.')}</p>`
        }
      </section>`
    }
    send(req, res, { page: 'zotero', project: projectId, message, tone, body })
  }

  if (zotero) {
    const text = value => (typeof value === 'string' ? value.slice(0, 200) : '')
    router.get(
      '/zotero',
      guarded('zotero', (req, res) =>
        showZotero(req, res, {
          projectId: projectIn(req.query.project),
          library: text(req.query.library),
          collection: text(req.query.collection),
          query: text(req.query.q),
          show: text(req.query.show),
        })
      )
    )

    router.post(
      '/zotero/import',
      guarded('zotero', async (req, res) => {
        const view = { projectId: projectIn(req.body.project), library: text(req.body.library), collection: text(req.body.collection), query: text(req.body.q), show: text(req.body.show) }
        const items = [].concat(req.body.items || []).filter(k => /^[A-Z0-9]{8}$/.test(k)).slice(0, 100)
        const everything = req.body.all === '1' && view.collection
        if (!everything && !items.length) throw new ZoteroError(t('Wähle mindestens ein Werk aus.'))
        const call = toolbox(server => registerZoteroTools(server, scopedFor(req), { store: zotero, config, userId: req.overleafUser._id }))
        const done = await call('import_from_zotero', {
          project: view.projectId || '',
          library: view.library || undefined,
          bib_file: text(req.body.bib_file) || undefined,
          ...(everything ? { collection: view.collection } : { items }),
        })
        const added = done.results.filter(r => r.status === 'added').length
        view.message = `${added ? t('Nach {file} übernommen: {n}', { n: added, file: code(done.bibFile) }) : t('Nichts Neues übernommen.')}${changes(done.results)}`
        view.tone = toneOf(done.results)
        await showZotero(req, res, view)
      })
    )
  }

  // ---- Templates -----------------------------------------------------

  router.get(
    '/templates',
    guarded('templates', async (req, res) => {
      const list = (await templates.list()).filter(x => x.project)
      const body = `<p class="muted">${t('Legt ein eigenes neues Projekt an, mit allen Dateien der Vorlage.')}</p>${
        list
          .map(
            x => `<section><h2>${escapeHtml(x.title)}</h2>
        ${x.description ? `<p>${escapeHtml(x.description)}</p>` : ''}
        <p class="muted small">${t('geändert {date}', { date: escapeHtml(formatDate(x.project.lastUpdated, config)) })}</p>
        <form method="post" action="${BASE}/templates" class="pick">${hidden(req, { template: x.id })}
          <label>${t('Name des neuen Projekts')} <input type="text" name="name" maxlength="150" required></label>
          <button type="submit" class="primary">${t('Projekt anlegen')}</button>
        </form></section>`
          )
          .join('') || `<section><p class="muted">${t('Auf diesem Server gibt es noch keine Vorlagen. Admins können Projekte als Vorlagen anbieten.')}</p></section>`
      }`
      send(req, res, { page: 'templates', body })
    })
  )

  router.post(
    '/templates',
    guarded('templates', async (req, res) => {
      const name = String(req.body.name || '').trim().slice(0, 150)
      if (!name) throw new OverleafError(t('Gib dem Projekt einen Namen.'))
      const call = toolbox(server => registerTools(server, scopedFor(req), config, null, templates))
      const made = await call('create_project', { name, template: String(req.body.template || '') })
      // Straight into the new project, as after "New Project" in Overleaf
      res.redirect(303, `/project/${made.id}`)
    })
  )

  return router
}
