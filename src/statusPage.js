// /mcp/admin/status: services, versions, self-check, disk space and backups.

import { randomBytes } from 'node:crypto'
import { escapeHtml, formatDate, sendPage } from './keysPage.js'
import { BASE, addAdminNavItem, formToken, formatBytes, layout, tile } from './adminPage.js'
import { backupDate, backupWarnings } from './status.js'

addAdminNavItem({ key: 'status', href: `${BASE}/status`, label: 'System' })

const DISK_WARN = 0.9
const SMOKE_TEST = 'docker exec -e MCP_URL=http://127.0.0.1:8090/mcp overleaf-mcp node scripts/smoke-test.mjs'
const BACKUP_SETUP = 'deploy/install.sh <toolkit-ordner> --backup-dir /var/backups/overleaf'

function badge(ok, okLabel = 'OK', errLabel = 'Fehler') {
  return ok
    ? `<span class="badge active">${escapeHtml(okLabel)}</span>`
    : `<span class="badge err">${escapeHtml(errLabel)}</span>`
}

function usageRow(label, used, total, note = '') {
  if (!total) return ''
  const share = used / total
  return `<tr>
    <td>${escapeHtml(label)}${note ? `<div class="small muted">${escapeHtml(note)}</div>` : ''}</td>
    <td><meter min="0" max="100" low="75" high="${DISK_WARN * 100}" optimum="0" value="${Math.min(100, Math.round(share * 100))}" aria-label="${Math.round(share * 100)} % belegt"></meter></td>
    <td class="num">${formatBytes(total - used)} frei</td>
    <td class="num">${formatBytes(total)}</td>
    <td class="num">${Math.round(share * 100)} %</td>
  </tr>`
}

function versionLabel(v) {
  if (v?.version) return v.version
  return v?.migrationDate ? `Datenbankstand ${v.migrationDate}` : '?'
}

/** Notices at the top of the page; empty when all is well. */
export function statusWarnings(s, now = new Date()) {
  const warnings = []
  const down = s.services.filter(x => !x.ok)
  if (down.length) warnings.push(`Nicht erreichbar: ${down.map(x => x.name).join(', ')}`)
  if (s.mongo.error) warnings.push(`MongoDB: ${s.mongo.error}`)
  if (s.redis.error) warnings.push(`Redis: ${s.redis.error}`)
  if (s.tex.error) warnings.push(`Testdokument kompiliert nicht: ${s.tex.error}`)
  if (s.selfcheck && !s.selfcheck.ok) warnings.push('Der letzte Selbsttest ist fehlgeschlagen, Details unten.')
  if (s.version?.previous) {
    const passedSince = s.passed && new Date(s.passed.at) >= new Date(s.version.since)
    if (!passedSince) {
      let from = versionLabel(s.version.previous.version)
      let to = versionLabel(s.version.version)
      if (from === to) {
        from = s.version.previous.fingerprint
        to = s.version.fingerprint
      }
      warnings.push(`Overleaf wurde aktualisiert (${from} → ${to}) und der Selbsttest ist seitdem noch nicht bestanden.`)
    }
  }
  for (const d of s.disks) {
    if (d.totalBytes && 1 - d.freeBytes / d.totalBytes >= DISK_WARN) warnings.push(`${d.label}: über 90 % belegt.`)
  }
  const m = s.mongo.value
  if (m?.fsTotalBytes && m.fsUsedBytes / m.fsTotalBytes >= DISK_WARN) warnings.push('Datenträger der Datenbank: über 90 % belegt.')
  if (s.backups.missing) warnings.push('Keine Backups eingerichtet (oder der Backup-Ordner ist nicht eingebunden).')
  warnings.push(...backupWarnings(s.backups, now))
  return warnings
}

export function renderStatusPage({ config, admin, s, nonce, message, now = new Date() }) {
  const date = d => escapeHtml(d ? formatDate(d, config) : '–')
  const token = formToken(config, admin._id)
  const warnings = statusWarnings(s, now)
  const up = s.services.filter(x => x.ok).length
  const ov = s.overleaf.value || {}
  const tex = s.tex.value
  const newest = s.backups.backups?.[0]
  const newestAt = newest && (newest.startedAt ? new Date(newest.startedAt) : backupDate(newest.name))

  const tiles = `<div class="tiles">
    ${tile(ov.version || (ov.migrationDate ? `Stand ${ov.migrationDate}` : '?'), 'Overleaf')}
    ${tile(tex ? tex.distribution : '?', 'TeX-Distribution')}
    ${tile(`${up}/${s.services.length}`, 'Dienste erreichbar')}
    ${tile(newestAt ? formatDate(newestAt, config) : 'keins', 'Letztes Backup')}
  </div>`

  const notice = warnings.length
    ? `<div class="notice warn" role="status"><strong>Bitte prüfen</strong><ul>${warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>`
    : `<div class="notice ok" role="status">Alles in Ordnung.</div>`

  const m = s.mongo.value
  const r = s.redis.value
  const versions = `<section>
    <h2>Versionen</h2>
    <dl class="facts">
      <dt>Overleaf</dt><dd>${
        ov.version
          ? `Community Edition ${escapeHtml(ov.version)} <span class="small muted">(${escapeHtml(ov.source)})</span>`
          : 'Community Edition, Version unbekannt <span class="small muted">(config/version des Toolkits nicht eingebunden)</span>'
      }</dd>
      <dt>Letzte Datenbank-Migration</dt><dd>${
        ov.migration ? `<code>${escapeHtml(ov.migration)}</code> <span class="small muted">ausgeführt ${date(ov.migratedAt)}</span>` : '–'
      }</dd>
      <dt>Diese Version seit</dt><dd>${date(s.version?.since)}${
        s.version?.previous ? ` <span class="small muted">vorher: ${escapeHtml(versionLabel(s.version.previous.version))}</span>` : ''
      }</dd>
      <dt>TeX</dt><dd>${tex ? escapeHtml(tex.line) : `<span class="badge err">Fehler</span> ${escapeHtml(s.tex.error || '')}`}</dd>
      <dt>MongoDB</dt><dd>${m ? escapeHtml(m.version) : escapeHtml(s.mongo.error)}</dd>
      <dt>Redis</dt><dd>${r ? `${escapeHtml(r.version)} <span class="small muted">${escapeHtml(r.usedMemory)} belegt</span>` : escapeHtml(s.redis.error)}</dd>
    </dl>
  </section>`

  const services = `<section>
    <h2>Dienste</h2>
    <div class="scroll"><table>
      <thead><tr><th>Dienst</th><th>Status</th><th class="num">Antwortzeit</th><th>Details</th></tr></thead>
      <tbody>${s.services
        .map(
          x => `<tr><td>${escapeHtml(x.name)}</td><td>${badge(x.ok)}</td><td class="num">${x.ms} ms</td><td class="small muted">${escapeHtml(x.detail)}</td></tr>`
        )
        .join('')}</tbody>
    </table></div>
  </section>`

  const sc = s.selfcheck
  const selfcheck = `<section>
    <h2>Selbsttest</h2>
    <p class="muted">Prüft lesend die internen Schnittstellen, die der MCP-Server benutzt, und kompiliert ein
    Testdokument. Läuft nach jedem Start und alle 6 Stunden, ändert nichts an Projekten.</p>
    ${
      sc
        ? `<p>${badge(sc.ok, 'Bestanden', 'Fehlgeschlagen')} am ${date(sc.at)} <span class="small muted">(${escapeHtml(
            { start: 'nach dem Start', timer: 'automatisch', manual: 'von Hand' }[sc.trigger] || sc.trigger
          )})</span></p>
    <div class="scroll"><table>
      <thead><tr><th>Prüfung</th><th>Ergebnis</th><th class="num">Dauer</th><th>Details</th></tr></thead>
      <tbody>${sc.checks
        .map(
          c => `<tr><td>${escapeHtml(c.name)}</td><td>${badge(c.ok)}</td><td class="num">${c.ms} ms</td><td class="small muted">${escapeHtml(c.detail)}</td></tr>`
        )
        .join('')}</tbody>
    </table></div>`
        : '<p>Noch nicht gelaufen.</p>'
    }
    <form method="post" action="${BASE}/status/selfcheck" class="tools mt">
      <input type="hidden" name="form_token" value="${token}">
      <button type="submit" class="primary">Selbsttest jetzt ausführen</button>
    </form>
    <p class="small muted">Vollständiger Test nach einem Overleaf-Update (legt ein Projekt „overleaf-mcp smoke test …“ an,
    bearbeitet und kompiliert es), auf dem Server:</p>
    <pre>${escapeHtml(SMOKE_TEST)}</pre>
  </section>`

  const diskRows = [
    m ? usageRow('Datenträger der Datenbank (Overleaf-Daten)', m.fsUsedBytes, m.fsTotalBytes, `MongoDB belegt ${formatBytes(m.storageBytes)}`) : '',
    ...s.disks.map(d => usageRow(d.label, d.totalBytes - d.freeBytes, d.totalBytes, d.path)),
  ].join('')
  const disks = `<section>
    <h2>Speicherplatz</h2>
    ${
      diskRows
        ? `<div class="scroll"><table>
      <thead><tr><th>Datenträger</th><th>Belegt</th><th class="num">Frei</th><th class="num">Größe</th><th class="num">Anteil</th></tr></thead>
      <tbody>${diskRows}</tbody>
    </table></div>`
        : '<p class="muted">Keine Angaben verfügbar.</p>'
    }
  </section>`

  return layout({
    title: 'System',
    admin,
    nonce,
    active: 'status',
    body: `<h1>System</h1>
  ${message ? `<div class="notice ok">${escapeHtml(message)}</div>` : ''}
  ${notice}
  ${tiles}
  ${versions}
  ${services}
  ${selfcheck}
  ${disks}
  ${renderBackups(s.backups, date)}`,
  })
}

function renderBackups(b, date) {
  if (b.missing) {
    return `<section id="backups">
    <h2>Backups</h2>
    <p>Hier erscheinen die Backups von <code>deploy/backup.sh</code>, sobald der Backup-Ordner im Container
    eingebunden ist. Einrichten (täglich, mit Aufbewahrung von 7 Tages- und 4 Wochenständen):</p>
    <pre>${escapeHtml(BACKUP_SETUP)}</pre>
    ${b.error ? `<p class="small muted">Fehler beim Lesen: ${escapeHtml(b.error)}</p>` : ''}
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
      <dt>Letzter Lauf</dt><dd>${badge(last.status === 'ok', 'Erfolgreich', 'Fehlgeschlagen')} ${date(last.startedAt)}${
        last.error ? ` <span class="small">${escapeHtml(last.error)}</span>` : ''
      }</dd>
      <dt>Ort auf dem Server</dt><dd><code>${escapeHtml(b.dest || '?')}</code></dd>
      <dt>Aufbewahrung</dt><dd>neuestes Backup der letzten ${Number(b.keepDaily) || 0} Tage und ${Number(b.keepWeekly) || 0} Wochen</dd>
      <dt>Insgesamt</dt><dd>${(b.backups || []).length} Backups, ${formatBytes(total)}</dd>
    </dl>
    ${
      rows
        ? `<div class="scroll mt"><table>
      <thead><tr><th>Erstellt</th><th>Ordner</th><th class="num">Größe</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`
        : ''
    }
    <p class="small muted">Die Backups liegen auf demselben Server wie Overleaf. Gegen Plattenausfall oder Verlust
    des Servers hilft nur eine Kopie woanders, z. B. regelmäßig per <code>rsync</code> oder <code>restic</code>.
    Wiederherstellen: siehe Abschnitt „Backups“ in der README.</p>
  </section>`
}

/** Routes for adminRouter's extraRoutes. */
export function statusRoutes({ config, status }) {
  return (router, { checkForm }) => {
    router.get('/status', async (req, res) => {
      const nonce = randomBytes(16).toString('base64')
      const s = await status.snapshot()
      const message = req.query.done === 'selfcheck' ? 'Selbsttest ausgeführt.' : null
      sendPage(res, renderStatusPage({ config, admin: req.admin, s, nonce, message }), nonce)
    })

    router.post('/status/selfcheck', async (req, res) => {
      if (!checkForm(req, res)) return
      await status.trackVersion().catch(() => {})
      await status.selfCheck({ trigger: 'manual' })
      console.log(`Admin ${req.admin.email} ran the self-check`)
      res.redirect(303, `${BASE}/status?done=selfcheck`)
    })
  }
}
