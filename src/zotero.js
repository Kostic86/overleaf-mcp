// Reads people's Zotero libraries through the Zotero web API. Each person
// stores their own Zotero key on /mcp/keys; it is kept encrypted with a key
// derived from MCP_TOKEN and is only ever used for reading.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { OverleafError } from './overleaf.js'

const COLLECTION = 'mcpZotero'
const PAGE = 100
const MAX_KEYS_PER_REQUEST = 50
const NOT_WORKS = '-attachment || note'

/** Something the person has to do or fix; shown to them as it is. */
export class ZoteroError extends OverleafError {
  constructor(message, code = 'failed') {
    super(message)
    this.code = code
  }
}

// ---------------------------------------------------------------------
// Stored keys
// ---------------------------------------------------------------------

export class ZoteroStore {
  constructor(db, secret) {
    this.accounts = db.collection(COLLECTION)
    this.encryptionKey = Buffer.from(hkdfSync('sha256', secret, 'overleaf-mcp', 'zotero-keys', 32))
  }

  encrypt(text, userId) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv)
    // Bound to the user, so a stored key is useless in another account
    cipher.setAAD(Buffer.from(String(userId)))
    const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
  }

  /** The text, or null when MCP_TOKEN has changed since. */
  decrypt(stored, userId) {
    try {
      const raw = Buffer.from(stored, 'base64')
      const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, raw.subarray(0, 12))
      decipher.setAAD(Buffer.from(String(userId)))
      decipher.setAuthTag(raw.subarray(12, 28))
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
    } catch {
      return null
    }
  }

  async save(userId, apiKey, { zoteroUserId, username, canWrite }) {
    await this.accounts.updateOne(
      { _id: userId },
      { $set: { key: this.encrypt(apiKey, userId), zoteroUserId, username, canWrite, connectedAt: new Date() } },
      { upsert: true }
    )
  }

  /** { username, zoteroUserId, canWrite, connectedAt, apiKey } or null; apiKey is null if unreadable. */
  async get(userId) {
    const account = await this.accounts.findOne({ _id: userId })
    if (!account) return null
    const { key, ...rest } = account
    return { ...rest, apiKey: this.decrypt(key, userId) }
  }

  async remove(userId) {
    await this.accounts.deleteOne({ _id: userId })
  }
}

// ---------------------------------------------------------------------
// The web API
// ---------------------------------------------------------------------

export class ZoteroClient {
  constructor({ apiKey, zoteroUserId = null, baseUrl = 'https://api.zotero.org', fetchFn = (...args) => fetch(...args), pauseMs = 1000 }) {
    this.apiKey = apiKey
    this.own = zoteroUserId ? `/users/${zoteroUserId}` : null
    this.baseUrl = baseUrl
    this.fetchFn = fetchFn
    this.pauseMs = pauseMs
  }

  async request(path, params = {}, retries = 2) {
    const url = new URL(this.baseUrl + path)
    for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, value)
    let res
    try {
      res = await this.fetchFn(url, {
        headers: { 'Zotero-API-Version': '3', 'Zotero-API-Key': this.apiKey, 'User-Agent': 'overleaf-mcp' },
        signal: AbortSignal.timeout(30000),
      })
    } catch (err) {
      throw new ZoteroError(`Could not reach Zotero: ${err.message}`, 'unreachable')
    }
    if ((res.status === 429 || res.status === 503) && retries > 0) {
      const asked = Number(res.headers.get('retry-after')) * 1000 || 0
      await new Promise(resolve => setTimeout(resolve, Math.min(Math.max(asked, this.pauseMs), 10000)))
      return this.request(path, params, retries - 1)
    }
    if (res.status === 403) throw new ZoteroError('Zotero does not accept the key (revoked, or without access to this library)', 'forbidden')
    if (res.status === 404) throw new ZoteroError('Zotero did not find that', 'not-found')
    if (!res.ok) throw new ZoteroError(`Zotero answered ${res.status}`, 'failed')
    return { data: await res.json(), total: Number(res.headers.get('total-results')) || 0 }
  }

  /** Whose key it is; throws ZoteroError for an unknown key. */
  async whoAmI() {
    const { data } = await this.request('/keys/current')
    const groups = Object.values(data.access?.groups || {})
    return {
      zoteroUserId: data.userID,
      username: data.username,
      canRead: Boolean(data.access?.user?.library) || groups.some(g => g.library),
      canWrite: Boolean(data.access?.user?.write) || groups.some(g => g.write),
    }
  }

  /** [{ name, path, group }]: the own library first, then groups. */
  async libraries() {
    const { data } = await this.request(`${this.own}/groups`, { limit: PAGE })
    return [
      { name: 'My Library', path: this.own, group: null },
      ...data.map(g => ({ name: g.data?.name || String(g.id), path: `/groups/${g.id}`, group: g.id })),
    ]
  }

  /** One library by group name or id; the own one without a reference. */
  async library(ref) {
    if (!ref || /^my library$/i.test(ref)) return { name: 'My Library', path: this.own, group: null }
    const all = await this.libraries()
    const found = all.find(l => String(l.group) === String(ref)) || all.find(l => l.name.toLowerCase() === String(ref).toLowerCase())
    if (!found) throw new ZoteroError(`Zotero library not found: ${ref}. Available: ${all.map(l => l.name).join(', ')}`, 'not-found')
    return found
  }

  /** [{ key, path: "Thesis/Chapter 2", items }] */
  async collections(library) {
    const all = []
    for (let start = 0; start < 1000; start += PAGE) {
      const { data, total } = await this.request(`${library.path}/collections`, { limit: PAGE, start })
      all.push(...data)
      if (!data.length || all.length >= total) break
    }
    const byKey = new Map(all.map(c => [c.key, c]))
    const pathOf = (c, depth = 0) => {
      const parent = depth < 20 && c.data.parentCollection && byKey.get(c.data.parentCollection)
      return parent ? `${pathOf(parent, depth + 1)}/${c.data.name}` : c.data.name
    }
    return all
      .map(c => ({ key: c.key, path: pathOf(c), items: c.meta?.numItems ?? null }))
      .sort((a, b) => a.path.localeCompare(b.path))
  }

  async collection(library, ref) {
    const all = await this.collections(library)
    const wanted = String(ref).toLowerCase()
    const byPath = all.filter(c => c.path.toLowerCase() === wanted)
    const byName = all.filter(c => c.path.toLowerCase().split('/').pop() === wanted)
    const found = all.find(c => c.key === ref) || byPath[0] || (byName.length === 1 && byName[0])
    if (found) return found
    throw new ZoteroError(
      byName.length
        ? `Several collections are called ${ref}: ${byName.map(c => c.path).join(', ')}`
        : `Zotero collection not found in ${library.name}: ${ref}`,
      'not-found'
    )
  }

  /** Works matching a search, newest changes first. */
  async search(library, { query, everything = false, collection, limit = 25, start } = {}) {
    const base = collection ? `${library.path}/collections/${collection.key}` : library.path
    const { data, total } = await this.request(`${base}/items/top`, {
      q: query || undefined,
      qmode: query ? (everything ? 'everything' : 'titleCreatorYear') : undefined,
      itemType: NOT_WORKS,
      sort: 'dateModified',
      limit,
      start: start || undefined,
    })
    return { items: data.filter(isWork), total, fetched: data.length }
  }

  /**
   * Works of a library or collection (without its subcollections), page by
   * page up to max, newest changes first. include: e.g. "data,bibtex".
   */
  async works(library, { collection, query, max, include } = {}) {
    const base = collection ? `${library.path}/collections/${collection.key}` : library.path
    const items = []
    let total = 0
    let complete = false
    for (let start = 0; items.length < max; start += PAGE) {
      const page = await this.request(`${base}/items/top`, {
        q: query || undefined,
        qmode: query ? 'titleCreatorYear' : undefined,
        itemType: NOT_WORKS,
        sort: 'dateModified',
        include,
        limit: PAGE,
        start,
      })
      total = page.total
      items.push(...page.data.filter(isWork))
      complete = !page.data.length || start + page.data.length >= total
      if (complete) break
    }
    // complete: every work there is was looked at
    return { items: items.slice(0, max), total, complete: complete && items.length <= max }
  }

  /** Works with their BibTeX or biblatex export, by item keys. */
  async exportItems(library, keys, format) {
    const items = []
    for (let i = 0; i < keys.length; i += MAX_KEYS_PER_REQUEST) {
      const chunk = keys.slice(i, i + MAX_KEYS_PER_REQUEST)
      const { data } = await this.request(`${library.path}/items`, { itemKey: chunk.join(','), include: `data,${format}`, limit: chunk.length })
      items.push(...data.filter(isWork))
    }
    return items
  }

  /** All works of a collection (without its subcollections), up to max. */
  async exportCollection(library, collection, format, max) {
    return this.works(library, { collection, max, include: `data,${format}` })
  }
}

function isWork(item) {
  return item?.data && !['attachment', 'note', 'annotation'].includes(item.data.itemType)
}

/** The citation key a person set in Zotero, also by Better BibTeX. */
export function pinnedKey(item) {
  const key = item.data.citationKey || /^\s*Citation Key:\s*(\S+)\s*$/im.exec(item.data.extra || '')?.[1]
  return key && /^[^\s,{}%#~\\"]+$/.test(key) ? key : null
}

/** Short form of an item for search results. */
export function describeItem(item) {
  const d = item.data
  return {
    key: item.key,
    title: d.title || d.shortTitle || '(no title)',
    creators: item.meta?.creatorSummary || undefined,
    year: /\d{4}/.exec(item.meta?.parsedDate || d.date || '')?.[0],
    type: d.itemType,
    in: d.publicationTitle || d.proceedingsTitle || d.bookTitle || undefined,
    doi: d.DOI || undefined,
    citationKey: pinnedKey(item) || undefined,
  }
}
