// /mcp/admin/status: services, versions, self-check, disk space and backups.

import { randomBytes } from 'node:crypto'
import { escapeHtml, formatDate, sendPage } from './keysPage.js'
import { BASE, addAdminNavItem, formToken, formatBytes, layout, tile } from './adminPage.js'
import { backupDate, backupProblems } from './status.js'
import { t, N } from './i18n.js'
import { UPGRADE_GUIDE, updateInfo } from './updates.js'

addAdminNavItem({ key: 'status', href: `${BASE}/status`, label: N('System') })

const DISK_WARN = 0.9
const SMOKE_TEST = 'docker exec -e MCP_URL=http://127.0.0.1:8090/mcp overleaf-mcp node scripts/smoke-test.mjs'
const BACKUP_SETUP = 'deploy/install.sh <toolkit-folder> --backup-dir /var/backups/overleaf'

function badge(ok, okLabel = 'OK', errLabel = t('Fehler')) {
  return ok
    ? `<span class="badge active">${escapeHtml(okLabel)}</span>`
    : `<span class="badge err">${escapeHtml(errLabel)}</span>`
}

function usageRow(label, used, total, note = '') {
  if (!total) return ''
  const share = used / total
  return `<tr>
    <td>${escapeHtml(t(label))}${note ? `<div class="small muted">${escapeHtml(note)}</div>` : ''}</td>
    <td><meter min="0" max="100" low="75" high="${DISK_WARN * 100}" optimum="0" value="${Math.min(100, Math.round(share * 100))}" aria-label="${escapeHtml(t('{n} % belegt', { n: Math.round(share * 100) }))}"></meter></td>
    <td class="num">${t('{size} frei', { size: formatBytes(total - used) })}</td>
    <td class="num">${formatBytes(total)}</td>
    <td class="num">${Math.round(share * 100)} %</td>
  </tr>`
}

/** Name of a self-check row; "Dienst <name>" rows name a service. */
function checkName(name) {
  return name.startsWith('Dienst ') ? t('Dienst {name}', { name: t(name.slice(7)) }) : t(name)
}

function versionLabel(v) {
  if (v?.version) return v.version
  return v?.migrationDate ? t('Datenbankstand {date}', { date: v.migrationDate }) : '?'
}

/** What is wrong: [{ id, text }]; empty when all is well. The ids stay the same between checks. */
export function statusProblems(s, now = new Date()) {
  const problems = []
  const add = (id, text) => problems.push({ id, text })
  for (const x of s.services) if (!x.ok) add(`service:${x.key || x.name}`, t('Nicht erreichbar: {names}', { names: t(x.name) }))
  if (s.mongo.error) add('mongo', `MongoDB: ${s.mongo.error}`)
  if (s.redis.error) add('redis', `Redis: ${s.redis.error}`)
  if (s.tex.error) add('tex', t('Testdokument kompiliert nicht: {error}', { error: t(s.tex.error) }))
  if (s.selfcheck && !s.selfcheck.ok) add('selfcheck', t('Der letzte Selbsttest ist fehlgeschlagen, Details unten.'))
  if (s.version?.previous) {
    const passedSince = s.passed && new Date(s.passed.at) >= new Date(s.version.since)
    if (!passedSince) {
      let from = versionLabel(s.version.previous.version)
      let to = versionLabel(s.version.version)
      if (from === to) {
        from = s.version.previous.fingerprint
        to = s.version.fingerprint
      }
      add('untested-version', t('Overleaf wurde aktualisiert ({from} → {to}) und der Selbsttest ist seitdem noch nicht bestanden.', { from, to }))
    }
  }
  for (const d of s.disks) {
    if (d.totalBytes && 1 - d.freeBytes / d.totalBytes >= DISK_WARN) add(`disk:${d.path}`, t('{name}: über 90 % belegt.', { name: t(d.label) }))
  }
  const m = s.mongo.value
  if (m?.fsTotalBytes && m.fsUsedBytes / m.fsTotalBytes >= DISK_WARN) add('disk:mongo', t('Datenträger der Datenbank: über 90 % belegt.'))
  if (s.backups.missing) add('no-backups', t('Keine Backups eingerichtet (oder der Backup-Ordner ist nicht eingebunden).'))
  problems.push(...backupProblems(s.backups, now))
  return problems
}

/** Notices at the top of the page; services that are down share one. */
export function statusWarnings(s, now = new Date()) {
  const down = s.services.filter(x => !x.ok)
  const rest = statusProblems(s, now).filter(p => !p.id.startsWith('service:')).map(p => p.text)
  return down.length ? [t('Nicht erreichbar: {names}', { names: down.map(x => t(x.name)).join(', ') }), ...rest] : rest
}

/** What notifications are about: not that backups were never set up. */
export async function problemsToReport(status, now = new Date()) {
  const s = await status.vitals()
  return statusProblems(s, now)
    .filter(p => p.id !== 'no-backups')
    .map(p => {
      if (p.id !== 'selfcheck') return p
      const failed = (s.selfcheck.checks || []).filter(c => !c.ok).map(c => checkName(c.name))
      return { ...p, text: t('Der Selbsttest ist fehlgeschlagen: {names}', { names: failed.join(', ') || '?' }) }
    })
}

/** Section about the notifications, with a test button. */
function notifySection(notify, date, token) {
  if (!notify.channels.length) {
    return `<section id="notify"><h2>${t('Benachrichtigungen')}</h2>
    <p>${t('Nicht eingerichtet. Der Server kann sich per E-Mail, ntfy (Push aufs Handy) oder Webhook melden, wenn ein Backup fehlschlägt, ein Dienst ausfällt, der Selbsttest scheitert oder der Speicherplatz knapp wird. Wie das geht, steht in der README unter „Benachrichtigungen“.')}</p>
  </section>`
  }
  return `<section id="notify"><h2>${t('Benachrichtigungen')}</h2>
    <dl class="facts">
      ${notify.channels.map(c => `<dt>${escapeHtml(t(c.name))}</dt><dd>${escapeHtml(c.target)}</dd>`).join('')}
      <dt>${t('Zuletzt gesendet')}</dt><dd>${date(notify.lastSentAt)}</dd>
      ${notify.lastError ? `<dt>${t('Letzter Fehler')}</dt><dd><span class="badge err">${t('Fehler')}</span> ${date(notify.lastErrorAt)} <span class="small">${escapeHtml(notify.lastError)}</span></dd>` : ''}
    </dl>
    <form method="post" action="${BASE}/status/notify-test" class="tools mt">
      <input type="hidden" name="form_token" value="${token}">
      <button type="submit">${t('Testnachricht senden')}</button>
    </form>
    <p class="small muted">${t('Der Server meldet Probleme, die länger als etwa 5 Minuten bestehen, erinnert alle 3 Tage und sagt Bescheid, wenn sie behoben sind. Fällt der ganze Server aus, kann er nichts melden: Dafür hilft ein Dienst von außen, der <code>/mcp/health</code> abfragt.')}</p>
  </section>`
}

/** Notice that there is a newer Overleaf, or ''. */
export function updateNotice(installed, latest) {
  const update = updateInfo(installed, latest?.version)
  if (!update?.available) return ''
  const link = (url, text) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${text}</a>`
  return `<div class="notice update" role="status"><strong>${t('Overleaf {version} ist verfügbar', { version: escapeHtml(update.latest) })}</strong>
    <ul>
      <li>${t('Installiert ist {version}.', { version: escapeHtml(installed) })} ${link(update.notes, t('Release-Notes'))} · ${link(UPGRADE_GUIDE, t('Anleitung zum Aktualisieren'))} (<code>bin/upgrade</code>)</li>
      ${update.major ? `<li>${t('Das ist ein großer Versionssprung: Lies vorher die Release-Notes, es können Schritte von Hand nötig sein.')}</li>` : ''}
      ${update.ownImage ? `<li>${t('Du nutzt ein eigenes Image, meist mit nachinstallierten TeX-Paketen. Nach dem Update fehlen sie und müssen neu installiert werden.')}</li>` : ''}
      <li>${t('Mach vorher ein Backup. Danach zeigt der Selbsttest, ob der MCP-Server mit der neuen Version läuft.')}</li>
    </ul></div>`
}

export function renderStatusPage({ config, admin, s, nonce, message, error, notify = null, now = new Date() }) {
  const date = d => escapeHtml(d ? formatDate(d, config) : '–')
  const token = formToken(config, admin._id)
  const warnings = statusWarnings(s, now)
  const up = s.services.filter(x => x.ok).length
  const ov = s.overleaf.value || {}
  const tex = s.tex.value
  const newest = s.backups.backups?.[0]
  const newestAt = newest && (newest.startedAt ? new Date(newest.startedAt) : backupDate(newest.name))

  const tiles = `<div class="tiles">
    ${tile(ov.version || (ov.migrationDate ? t('Stand {date}', { date: ov.migrationDate }) : '?'), 'Overleaf')}
    ${tile(tex ? tex.distribution : '?', t('TeX-Distribution'))}
    ${tile(`${up}/${s.services.length}`, t('Dienste erreichbar'))}
    ${tile(newestAt ? formatDate(newestAt, config) : t('keins'), t('Letztes Backup'))}
  </div>`

  const notice = warnings.length
    ? `<div class="notice warn" role="status"><strong>${t('Bitte prüfen')}</strong><ul>${warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>`
    : `<div class="notice ok" role="status">${t('Alles in Ordnung.')}</div>`

  const m = s.mongo.value
  const r = s.redis.value
  const versions = `<section>
    <h2>${t('Versionen')}</h2>
    <dl class="facts">
      <dt>Overleaf</dt><dd>${
        ov.version
          ? `Community Edition ${escapeHtml(ov.version)} <span class="small muted">(${escapeHtml(t(ov.source))})</span>`
          : `${t('Community Edition, Version unbekannt')} <span class="small muted">${t('(config/version des Toolkits nicht eingebunden)')}</span>`
      }</dd>
      ${
        s.latest
          ? `<dt>${t('Neueste Version')}</dt><dd>${escapeHtml(s.latest.version || '?')} <span class="small muted">${
              s.latest.error
                ? t('zuletzt nicht abrufbar: {error}', { error: escapeHtml(s.latest.error) })
                : t('geprüft {date}', { date: date(s.latest.checkedAt) })
            }</span></dd>`
          : ''
      }
      <dt>${t('Letzte Datenbank-Migration')}</dt><dd>${
        ov.migration ? `<code>${escapeHtml(ov.migration)}</code> <span class="small muted">${t('ausgeführt {date}', { date: date(ov.migratedAt) })}</span>` : '–'
      }</dd>
      <dt>${t('Diese Version seit')}</dt><dd>${date(s.version?.since)}${
        s.version?.previous ? ` <span class="small muted">${t('vorher: {version}', { version: escapeHtml(versionLabel(s.version.previous.version)) })}</span>` : ''
      }</dd>
      <dt>TeX</dt><dd>${tex ? escapeHtml(tex.line) : `<span class="badge err">${t('Fehler')}</span> ${escapeHtml(t(s.tex.error || ''))}`}</dd>
      <dt>MongoDB</dt><dd>${m ? escapeHtml(m.version) : escapeHtml(s.mongo.error)}</dd>
      <dt>Redis</dt><dd>${r ? `${escapeHtml(r.version)} <span class="small muted">${t('{size} belegt', { size: escapeHtml(r.usedMemory) })}</span>` : escapeHtml(s.redis.error)}</dd>
    </dl>
  </section>`

  const services = `<section>
    <h2>${t('Dienste')}</h2>
    <div class="scroll"><table>
      <thead><tr><th>${t('Dienst')}</th><th>${t('Status')}</th><th class="num">${t('Antwortzeit')}</th><th>${t('Details')}</th></tr></thead>
      <tbody>${s.services
        .map(
          x => `<tr><td>${escapeHtml(t(x.name))}</td><td>${badge(x.ok)}</td><td class="num">${x.ms} ms</td><td class="small muted">${escapeHtml(x.detail)}</td></tr>`
        )
        .join('')}</tbody>
    </table></div>
  </section>`

  const sc = s.selfcheck
  const selfcheck = `<section>
    <h2>${t('Selbsttest')}</h2>
    <p class="muted">${t('Prüft lesend die internen Schnittstellen, die der MCP-Server benutzt, und kompiliert ein Testdokument. Läuft nach jedem Start und alle 6 Stunden, ändert nichts an Projekten.')}</p>
    ${
      sc
        ? `<p>${badge(sc.ok, t('Bestanden'), t('Fehlgeschlagen'))} ${t('am {date}', { date: date(sc.at) })} <span class="small muted">(${escapeHtml(
            { start: t('nach dem Start'), timer: t('automatisch'), manual: t('von Hand') }[sc.trigger] || sc.trigger
          )})</span></p>
    <div class="scroll"><table>
      <thead><tr><th>${t('Prüfung')}</th><th>${t('Ergebnis')}</th><th class="num">${t('Dauer')}</th><th>${t('Details')}</th></tr></thead>
      <tbody>${sc.checks
        .map(
          c => `<tr><td>${escapeHtml(checkName(c.name))}</td><td>${badge(c.ok)}</td><td class="num">${c.ms} ms</td><td class="small muted">${escapeHtml(t(c.detail ?? ''))}</td></tr>`
        )
        .join('')}</tbody>
    </table></div>`
        : `<p>${t('Noch nicht gelaufen.')}</p>`
    }
    <form method="post" action="${BASE}/status/selfcheck" class="tools mt">
      <input type="hidden" name="form_token" value="${token}">
      <button type="submit" class="primary">${t('Selbsttest jetzt ausführen')}</button>
    </form>
    <p class="small muted">${t('Vollständiger Test nach einem Overleaf-Update (legt ein Projekt „overleaf-mcp smoke test …“ an, bearbeitet und kompiliert es), auf dem Server:')}</p>
    <pre>${escapeHtml(SMOKE_TEST)}</pre>
  </section>`

  const diskRows = [
    m ? usageRow(N('Datenträger der Datenbank (Overleaf-Daten)'), m.fsUsedBytes, m.fsTotalBytes, t('MongoDB belegt {size}', { size: formatBytes(m.storageBytes) })) : '',
    ...s.disks.map(d => usageRow(d.label, d.totalBytes - d.freeBytes, d.totalBytes, d.path)),
  ].join('')
  const disks = `<section>
    <h2>${t('Speicherplatz')}</h2>
    ${
      diskRows
        ? `<div class="scroll"><table>
      <thead><tr><th>${t('Datenträger')}</th><th>${t('Belegt')}</th><th class="num">${t('Frei')}</th><th class="num">${t('Größe')}</th><th class="num">${t('Anteil')}</th></tr></thead>
      <tbody>${diskRows}</tbody>
    </table></div>`
        : `<p class="muted">${t('Keine Angaben verfügbar.')}</p>`
    }
  </section>`

  return layout({
    title: t('System'),
    admin,
    nonce,
    active: 'status',
    body: `<h1>${t('System')}</h1>
  ${message ? `<div class="notice ok">${escapeHtml(message)}</div>` : ''}
  ${error ? `<div class="notice err">${escapeHtml(error)}</div>` : ''}
  ${notice}
  ${updateNotice(ov.version, s.latest)}
  ${tiles}
  ${versions}
  ${services}
  ${selfcheck}
  ${disks}
  ${renderBackups(s.backups, date)}
  ${notify ? notifySection(notify, date, token) : ''}`,
  })
}

function renderBackups(b, date) {
  if (b.missing) {
    return `<section id="backups">
    <h2>Backups</h2>
    <p>${t('Hier erscheinen die Backups von <code>deploy/backup.sh</code>, sobald der Backup-Ordner im Container eingebunden ist. Einrichten (täglich, mit Aufbewahrung von 7 Tages- und 4 Wochenständen):')}</p>
    <pre>${escapeHtml(BACKUP_SETUP)}</pre>
    ${b.error ? `<p class="small muted">${t('Fehler beim Lesen: {error}', { error: escapeHtml(b.error) })}</p>` : ''}
  </section>`
  }
  const last = b.lastRun || {}
  const rows = (b.backups || [])
    .map(
      x => `<tr>
        <td data-sort="${escapeHtml(x.name)}">${date(x.startedAt || backupDate(x.name))}</td>
        <td><code>${escapeHtml(x.name)}</code></td>
        <td class="num" data-sort="${Number(x.bytes) || 0}">${formatBytes(x.bytes)}</td>
      </tr>`
    )
    .join('')
  const total = (b.backups || []).reduce((sum, x) => sum + (Number(x.bytes) || 0), 0)
  return `<section id="backups">
    <h2>Backups</h2>
    <dl class="facts">
      <dt>${t('Letzter Lauf')}</dt><dd>${badge(last.status === 'ok', t('Erfolgreich'), t('Fehlgeschlagen'))} ${date(last.startedAt)}${
        last.error ? ` <span class="small">${escapeHtml(last.error)}</span>` : ''
      }</dd>
      <dt>${t('Ort auf dem Server')}</dt><dd><code>${escapeHtml(b.dest || '?')}</code></dd>
      <dt>${t('Aufbewahrung')}</dt><dd>${t('neuestes Backup der letzten {days} Tage und {weeks} Wochen', { days: Number(b.keepDaily) || 0, weeks: Number(b.keepWeekly) || 0 })}</dd>
      <dt>${t('Insgesamt')}</dt><dd>${t('{n} Backups, {size}', { n: (b.backups || []).length, size: formatBytes(total) })}</dd>
    </dl>
    ${
      rows
        ? `<div class="scroll mt"><table>
      <thead><tr><th>${t('Erstellt')}</th><th>${t('Ordner')}</th><th class="num">${t('Größe')}</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`
        : ''
    }
    <p class="small muted">${t('Die Backups liegen auf demselben Server wie Overleaf. Gegen Plattenausfall oder Verlust des Servers hilft nur eine Kopie woanders, z. B. regelmäßig per <code>rsync</code> oder <code>restic</code>. Wiederherstellen: siehe Abschnitt „Backups“ in der README.')}</p>
  </section>`
}

/** Routes for adminRouter's extraRoutes. */
export function statusRoutes({ config, status, notifier }) {
  return (router, { checkForm }) => {
    async function show(req, res, extra = {}) {
      const nonce = randomBytes(16).toString('base64')
      const [s, notify] = await Promise.all([status.snapshot(), notifier.info()])
      sendPage(res, renderStatusPage({ config, admin: req.admin, s, notify, nonce, ...extra }), nonce)
    }

    router.get('/status', async (req, res) => {
      const messages = { selfcheck: t('Selbsttest ausgeführt.'), notified: t('Testnachricht gesendet.') }
      await show(req, res, { message: messages[req.query.done] })
    })

    router.post('/status/selfcheck', async (req, res) => {
      if (!checkForm(req, res)) return
      await status.trackVersion().catch(() => {})
      await Promise.all([status.selfCheck({ trigger: 'manual' }), config.updateCheck && status.checkForUpdate()])
      console.log(`Admin ${req.admin.email} ran the self-check`)
      res.redirect(303, `${BASE}/status?done=selfcheck`)
    })

    router.post('/status/notify-test', async (req, res) => {
      if (!checkForm(req, res)) return
      const errors = notifier.enabled ? await notifier.test() : []
      if (errors.length) return show(req, res, { error: t('Nicht gesendet: {error}', { error: errors.join('; ') }) })
      res.redirect(303, `${BASE}/status?done=notified`)
    })
  }
}
