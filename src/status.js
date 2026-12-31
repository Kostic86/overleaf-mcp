// What the status page shows: health of Overleaf's services, versions,
// disk space, backups, and a self-check of the internal APIs this server
// uses. Nothing here changes Overleaf data.

import { readFile, statfs } from 'node:fs/promises'
import { t, N } from './i18n.js'
import { fetchLatestVersion, updateInfo } from './updates.js'

const TEXLIVE_CACHE_MS = 60 * 60 * 1000
// Compile folder for the test document. Overleaf serves output files only
// for hex project ids; no real project has an id with timestamp 0.
const STATUS_PROJECT = '000000000000000000000000'
const STATUS_COLLECTION = 'mcpStatus'

/** Overleaf's services and their /status URLs. */
export function serviceList(config) {
  const internal = port => `http://127.0.0.1:${port}`
  const list = [
    { key: 'web', name: 'Web', url: config.webUrl },
    { key: 'real-time', name: N('Echtzeit (Editor)'), url: internal(3026) },
    { key: 'document-updater', name: 'Document Updater', url: config.docUpdaterUrl },
    { key: 'docstore', name: 'Docstore', url: config.docstoreUrl },
    { key: 'filestore', name: 'Filestore', url: config.filestoreUrl },
    { key: 'clsi', name: N('Kompilieren (CLSI)'), url: config.clsiUrl },
    { key: 'chat', name: 'Chat', url: config.chatUrl },
    { key: 'project-history', name: N('Projekt-Verlauf'), url: config.projectHistoryUrl },
    { key: 'history-v1', name: N('Verlaufsspeicher'), url: internal(3100) },
    { key: 'notifications', name: N('Benachrichtigungen'), url: internal(3042) },
  ]
  // Word import and export, when set up
  if (config.pandocUrl) list.push({ key: 'pandoc', name: N('Word-Umwandlung (pandoc)'), url: config.pandocUrl, path: '/version' })
  return list
}

async function timed(fn) {
  const start = Date.now()
  try {
    const detail = await fn()
    return { ok: true, ms: Date.now() - start, detail: detail ?? '' }
  } catch (err) {
    return { ok: false, ms: Date.now() - start, detail: err.message }
  }
}

async function expectStatus(url, options = {}, expected = 200) {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000), ...options })
  await res.arrayBuffer().catch(() => {})
  if (res.status !== expected) throw new Error(`HTTP ${res.status}`)
  return `HTTP ${res.status}`
}

/** "pdfTeX 3.141592653-2.6-1.40.26 (TeX Live 2025)" from the first log line. */
export function parseTexVersion(log) {
  const first = String(log).split('\n').find(line => line.startsWith('This is ')) || ''
  const match = first.match(/^This is (\S+), Version (\S+) \(([^)]*)\)/)
  if (!match) return null
  return { engine: match[1], version: match[2], distribution: match[3], line: first.trim() }
}

/** "2026-06-18" from a migration name like 20260618090000_unset_... */
export function migrationDate(name) {
  const match = String(name || '').match(/^(\d{4})(\d{2})(\d{2})/)
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null
}

/** Problems with the backups, from status.json of deploy/backup.sh: [{ id, text }]. */
export function backupProblems(backups, now = new Date(), maxAgeHours = 36) {
  if (!backups || backups.missing) return []
  const problems = []
  if (backups.lastRun?.status === 'failed') {
    problems.push({
      id: 'backup-failed',
      text: t('Das letzte Backup ist fehlgeschlagen: {error}', { error: backups.lastRun.error || t('unbekannter Fehler') }),
    })
  }
  const newest = backups.backups?.[0]
  if (!newest) {
    problems.push({ id: 'backup-none', text: t('Es gibt noch kein vollständiges Backup.') })
  } else {
    const at = newest.startedAt ? new Date(newest.startedAt) : backupDate(newest.name)
    if (at && now - at > maxAgeHours * 3600 * 1000) {
      problems.push({ id: 'backup-old', text: t('Das neueste Backup ist älter als {hours} Stunden.', { hours: maxAgeHours }) })
    }
  }
  return problems
}

export const backupWarnings = (...args) => backupProblems(...args).map(p => p.text)

/** Local time encoded in a backup folder name (YYYY-MM-DD_HHMMSS). */
export function backupDate(name) {
  const m = String(name).match(/^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})$/)
  return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null
}

export class StatusService {
  constructor(config, overleaf) {
    this.config = config
    this.overleaf = overleaf
    this.texCache = null
    this.running = null
  }

  get collection() {
    return this.overleaf.db.collection(STATUS_COLLECTION)
  }

  async services() {
    return Promise.all(
      serviceList(this.config).map(async service => ({
        ...service,
        ...(await timed(() => expectStatus(`${service.url}${service.path || '/status'}`))),
      }))
    )
  }

  async mongo() {
    const db = this.overleaf.db
    const [build, stats] = await Promise.all([
      db.admin().command({ buildInfo: 1 }),
      db.command({ dbStats: 1 }),
    ])
    return {
      version: build.version,
      dataBytes: stats.dataSize,
      storageBytes: stats.storageSize,
      fsUsedBytes: stats.fsUsedSize,
      fsTotalBytes: stats.fsTotalSize,
    }
  }

  async redis() {
    const client = await this.overleaf._redis()
    const info = await client.info()
    const field = name => info.match(new RegExp(`^${name}:(.*)$`, 'm'))?.[1]?.trim()
    return { version: field('redis_version'), usedMemory: field('used_memory_human') }
  }

  /** Overleaf's version from the toolkit's config/version and the newest migration. */
  async overleafVersion() {
    let version = process.env.OVERLEAF_VERSION || null
    let source = version ? 'OVERLEAF_VERSION' : null
    if (!version) {
      try {
        version = (await readFile(this.config.overleafVersionFile, 'utf8')).trim() || null
        source = version ? N('config/version des Toolkits') : null
      } catch {
        // Not mounted
      }
    }
    const migration = await this.overleaf.db
      .collection('migrations')
      .find({}, { projection: { name: 1, migratedAt: 1 } })
      .sort({ name: -1 })
      .limit(1)
      .next()
    return {
      version,
      source,
      migration: migration?.name || null,
      migrationDate: migrationDate(migration?.name),
      migratedAt: migration?.migratedAt || null,
    }
  }

  /** TeX Live version from a tiny compile, cached for an hour. */
  async texLive({ refresh = false } = {}) {
    if (!refresh && this.texCache && Date.now() - this.texCache.at < TEXLIVE_CACHE_MS) {
      return this.texCache.value
    }
    const request = {
      compile: {
        options: { compiler: 'pdflatex', timeout: 60, draft: true },
        rootResourcePath: 'main.tex',
        resources: [
          {
            path: 'main.tex',
            content: '\\documentclass{article}\\begin{document}overleaf-mcp status\\end{document}\n',
          },
        ],
      },
    }
    const base = `${this.config.clsiUrl}/project/${STATUS_PROJECT}`
    const res = await fetch(`${base}/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(90 * 1000),
    })
    if (!res.ok) throw new Error(`Kompilieren: HTTP ${res.status}`)
    const { compile } = await res.json()
    const log = (compile.outputFiles || []).find(f => f.path === 'output.log')
    let parsed = null
    if (log) {
      const text = await this.overleaf.fetchOutput(new URL(log.url, 'http://clsi').pathname, 'text')
      parsed = parseTexVersion(text)
    }
    // Remove the compile folder again
    await fetch(base, { method: 'DELETE', signal: AbortSignal.timeout(10000) }).catch(() => {})
    if (compile.status !== 'success') throw new Error(`Testdokument: ${compile.status}`)
    if (!parsed) throw new Error(N('Version nicht im Log gefunden'))
    this.texCache = { at: Date.now(), value: parsed }
    return parsed
  }

  async disks() {
    const paths = [
      { label: N('Docker-Speicher (Container dieses Servers)'), path: '/' },
      { label: N('Backup-Ordner'), path: this.config.backupDir },
    ]
    const result = []
    for (const { label, path } of paths) {
      if (!path) continue
      try {
        const s = await statfs(path)
        result.push({
          label,
          path,
          totalBytes: s.blocks * s.bsize,
          freeBytes: s.bavail * s.bsize,
        })
      } catch {
        // Not mounted
      }
    }
    return result
  }

  /** status.json written by deploy/backup.sh, or { missing: true }. */
  async backups() {
    if (!this.config.backupDir) return { missing: true }
    try {
      const raw = await readFile(`${this.config.backupDir}/status.json`, 'utf8')
      return JSON.parse(raw)
    } catch (err) {
      return { missing: true, error: err.code === 'ENOENT' ? null : err.message }
    }
  }

  /**
   * Check the internal APIs this server relies on, without changing
   * anything. Read-only calls against the most recently changed project.
   */
  async selfCheck({ trigger = 'manual' } = {}) {
    if (this.running) return this.running
    this.running = this._selfCheck(trigger).finally(() => {
      this.running = null
    })
    return this.running
  }

  async _selfCheck(trigger) {
    const { config, overleaf } = this
    const checks = []
    const add = async (name, fn) => checks.push({ name, ...(await timed(fn)) })

    await add('MongoDB', async () => {
      await overleaf.db.command({ ping: 1 })
      return 'ping'
    })
    await add('Redis', async () => {
      const client = await overleaf._redis()
      return await client.ping()
    })
    for (const service of await this.services()) {
      checks.push({ name: `Dienst ${service.name}`, ok: service.ok, ms: service.ms, detail: service.detail })
    }

    const project = await overleaf.db
      .collection('projects')
      .find({}, { projection: { _id: 1, overleaf: 1 } })
      .sort({ lastUpdated: -1 })
      .limit(1)
      .next()
    if (project) {
      const id = project._id.toString()
      await add(N('Interne Web-API (Zugangsdaten WEB_API_PASSWORD)'), async () => {
        const res = await fetch(`${config.webUrl}/project/${id}/details`, {
          headers: { Authorization: overleaf._webAuth() },
          signal: AbortSignal.timeout(5000),
        })
        if (res.status === 401) throw new Error(N('HTTP 401: WEB_API_USER oder WEB_API_PASSWORD passt nicht'))
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return N('angemeldet')
      })
      await add(N('Docstore: Projekt lesen'), async () => {
        const res = await fetch(`${config.docstoreUrl}/project/${id}/doc-deleted`, { signal: AbortSignal.timeout(5000) })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return 'ok'
      })
      await add(N('Projekt-Verlauf: Version lesen'), async () => {
        const version = await overleaf.getCurrentVersion(id)
        return `Version ${version}`
      })
      await add(N('Chat: Nachrichten lesen'), async () => {
        const res = await fetch(`${config.chatUrl}/project/${id}/messages?limit=1`, { signal: AbortSignal.timeout(5000) })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return 'ok'
      })
    } else {
      checks.push({ name: N('Projekt-APIs'), ok: true, ms: 0, detail: N('übersprungen: noch kein Projekt') })
    }
    await add(N('Kompilieren (Testdokument)'), async () => {
      const tex = await this.texLive({ refresh: true })
      return tex.line
    })

    const version = await this.overleafVersion().catch(() => ({}))
    const result = {
      at: new Date(),
      trigger,
      ok: checks.every(c => c.ok),
      checks,
      fingerprint: fingerprint(version),
    }
    await this.collection.updateOne({ _id: 'selfcheck' }, { $set: result }, { upsert: true })
    if (result.ok) {
      await this.collection.updateOne(
        { _id: 'selfcheck-passed' },
        { $set: { at: result.at, fingerprint: result.fingerprint } },
        { upsert: true }
      )
    }
    console.log(`Self-check (${trigger}): ${result.ok ? 'passed' : 'FAILED'}`)
    return result
  }

  /**
   * Remember the Overleaf version and note when it changes, so the page can
   * say "updated on ..." and whether the self-check passed since.
   */
  async trackVersion() {
    const version = await this.overleafVersion()
    const current = fingerprint(version)
    const stored = await this.collection.findOne({ _id: 'version' })
    if (!stored) {
      await this.collection.insertOne({ _id: 'version', fingerprint: current, version, since: new Date() })
      return { changed: false, firstSeen: true }
    }
    if (stored.fingerprint !== current) {
      await this.collection.updateOne(
        { _id: 'version' },
        {
          $set: {
            fingerprint: current,
            version,
            since: new Date(),
            previous: { fingerprint: stored.fingerprint, version: stored.version, since: stored.since },
          },
        }
      )
      console.log(`Overleaf changed: ${stored.fingerprint} -> ${current}`)
      return { changed: true }
    }
    return { changed: false }
  }

  /** Check once after start and then every few hours. */
  startBackground({ delayMs = 60 * 1000, everyMs = 6 * 60 * 60 * 1000 } = {}) {
    const run = async trigger => {
      try {
        await this.trackVersion()
        await this.selfCheck({ trigger })
      } catch (err) {
        console.error('Self-check could not run:', err.message)
      }
    }
    this.startTimer = setTimeout(() => run('start'), delayMs)
    this.interval = setInterval(() => run('timer'), everyMs)
    this.startTimer.unref?.()
    this.interval.unref?.()
  }

  /** Ask for the latest Overleaf version and remember the answer. */
  async checkForUpdate() {
    const checkedAt = new Date()
    try {
      const version = await fetchLatestVersion()
      await this.collection.updateOne({ _id: 'latest' }, { $set: { version, checkedAt, error: null } }, { upsert: true })
    } catch (err) {
      // Keep the last known version
      await this.collection.updateOne({ _id: 'latest' }, { $set: { checkedAt, error: err.message } }, { upsert: true })
    }
  }

  /** Look for a newer Overleaf shortly after start and then once a day. */
  startUpdateCheck({ delayMs = 30 * 1000, everyMs = 24 * 60 * 60 * 1000 } = {}) {
    const run = () => this.checkForUpdate().catch(err => console.error('Update check could not run:', err.message))
    this.updateTimers = [setTimeout(run, delayMs), setInterval(run, everyMs)]
    for (const timer of this.updateTimers) timer.unref?.()
  }

  stop() {
    this.updateTimers?.forEach(clearInterval)
    clearTimeout(this.startTimer)
    clearInterval(this.interval)
  }

  /**
   * What the notifications look at, every few minutes: like snapshot(), but
   * without compiling (the self-check does that) and with a broken database
   * reported instead of thrown.
   */
  async vitals() {
    const orNull = promise => promise.catch(() => null)
    const [services, mongo, redis, disks, backups] = await Promise.all([
      this.services(),
      this.mongo().then(value => ({ value }), err => ({ error: err.message })),
      this.redis().then(value => ({ value }), err => ({ error: err.message })),
      this.disks(),
      this.backups(),
    ])
    const [selfcheck, passed, version] = mongo.error
      ? [null, null, null]
      : await Promise.all(['selfcheck', 'selfcheck-passed', 'version'].map(_id => orNull(this.collection.findOne({ _id }))))
    return { services, mongo, redis, tex: {}, disks, backups, selfcheck, passed, version }
  }

  /** The newer Overleaf version, or null. */
  async newerVersion() {
    if (!this.config.updateCheck) return null
    const [installed, latest] = await Promise.all([this.overleafVersion(), this.collection.findOne({ _id: 'latest' })])
    const update = updateInfo(installed.version, latest?.version)
    return update?.available ? update.latest : null
  }

  /** Everything the page needs. Parts that fail are reported, not thrown. */
  async snapshot() {
    const settle = async fn => {
      try {
        return { value: await fn() }
      } catch (err) {
        return { error: err.message }
      }
    }
    await this.trackVersion().catch(() => {})
    const [services, mongo, redis, overleaf, tex, disks, backups, selfcheck, passed, version, latest] = await Promise.all([
      this.services(),
      settle(() => this.mongo()),
      settle(() => this.redis()),
      settle(() => this.overleafVersion()),
      settle(() => this.texLive()),
      this.disks(),
      this.backups(),
      this.collection.findOne({ _id: 'selfcheck' }),
      this.collection.findOne({ _id: 'selfcheck-passed' }),
      this.collection.findOne({ _id: 'version' }),
      this.config.updateCheck ? this.collection.findOne({ _id: 'latest' }) : null,
    ])
    return { services, mongo, redis, overleaf, tex, disks, backups, selfcheck, passed, version, latest }
  }
}

/** What identifies an Overleaf version for "changed since" notices. */
export function fingerprint(version) {
  return [version?.version || '?', version?.migration || '?'].join(' / ')
}
