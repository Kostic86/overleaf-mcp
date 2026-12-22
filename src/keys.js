// Personal access keys: each Overleaf user can create keys that act as
// that user. Only a SHA-256 hash of each key is stored.
//
// A key can be limited: read-only, to some projects, and with an expiry
// date. Overleaf's own rights still apply on top: a key never reaches
// more than its user.

import { createHash, randomBytes } from 'node:crypto'
import { t } from './i18n.js'
import { ObjectId } from 'mongodb'

const COLLECTION = 'mcpAccessKeys'
const PREFIX = 'olmcp_'
export const MAX_KEYS_PER_USER = 20
export const MAX_NAME_LENGTH = 60
export const MAX_PROJECTS_PER_KEY = 100
export const EXPIRY_CHOICES = [0, 7, 30, 90, 365]
const DAY_MS = 24 * 60 * 60 * 1000
// Write lastUsedAt at most this often per key
const TOUCH_INTERVAL_MS = 60 * 1000

function hash(key) {
  return createHash('sha256').update(key).digest('hex')
}

export function looksLikeKey(value) {
  return typeof value === 'string' && value.startsWith(PREFIX) && value.length === PREFIX.length + 64
}

export class KeyStore {
  constructor(db) {
    this.keys = db.collection(COLLECTION)
    this.lastTouched = new Map()
  }

  async init() {
    await this.keys.createIndex({ hash: 1 }, { unique: true })
    await this.keys.createIndex({ userId: 1 })
  }

  /**
   * Create a key. Returns the key itself; it cannot be read again later.
   * Options: readOnly, projectIds (null for all projects), expiresInDays
   * (0 or missing for never). Project ids must already be checked to
   * belong to the user.
   */
  async create(userId, name, { readOnly = false, projectIds = null, expiresInDays = 0 } = {}) {
    const count = await this.keys.countDocuments({ userId })
    if (count >= MAX_KEYS_PER_USER) {
      throw new KeyError(t('Du hast schon {n} Schlüssel. Widerrufe zuerst einen.', { n: MAX_KEYS_PER_USER }))
    }
    if (projectIds) {
      if (projectIds.length === 0) throw new KeyError(t('Wähle mindestens ein Projekt aus.'))
      if (projectIds.length > MAX_PROJECTS_PER_KEY) {
        throw new KeyError(t('Höchstens {n} Projekte pro Schlüssel.', { n: MAX_PROJECTS_PER_KEY }))
      }
    }
    const days = Number(expiresInDays) || 0
    if (!EXPIRY_CHOICES.includes(days)) throw new KeyError(t('Ungültige Gültigkeitsdauer.'))
    const now = new Date()
    const key = PREFIX + randomBytes(32).toString('hex')
    await this.keys.insertOne({
      userId,
      name: String(name || '').trim().slice(0, MAX_NAME_LENGTH) || 'Key',
      hash: hash(key),
      // Shown in the list so people can tell their keys apart
      hint: key.slice(PREFIX.length, PREFIX.length + 6),
      createdAt: now,
      lastUsedAt: null,
      readOnly: Boolean(readOnly),
      projectIds: projectIds ? [...new Set(projectIds.map(String))].map(id => new ObjectId(id)) : null,
      expiresAt: days ? new Date(now.getTime() + days * DAY_MS) : null,
    })
    return key
  }

  /** Number of keys and last use per user id (as string), for the admin page. */
  async statsByUser() {
    const rows = await this.keys
      .aggregate([{ $group: { _id: '$userId', count: { $sum: 1 }, lastUsedAt: { $max: '$lastUsedAt' } } }])
      .toArray()
    return new Map(rows.filter(r => r._id).map(r => [r._id.toString(), { count: r.count, lastUsedAt: r.lastUsedAt }]))
  }

  async list(userId) {
    return this.keys
      .find({ userId }, { projection: { hash: 0 } })
      .sort({ createdAt: -1 })
      .toArray()
  }

  async revoke(userId, keyId) {
    if (!ObjectId.isValid(keyId)) return false
    const result = await this.keys.deleteOne({ _id: new ObjectId(keyId), userId })
    return result.deletedCount === 1
  }

  /** Revoke all keys of a user. Returns how many were revoked. */
  async revokeAll(userId) {
    const result = await this.keys.deleteMany({ userId })
    return result.deletedCount
  }

  /**
   * What a key may do: { userId, keyId, name, readOnly, projectIds,
   * expiresAt }, or null for unknown and expired keys.
   */
  async verify(key) {
    if (!looksLikeKey(key)) return null
    const entry = await this.keys.findOne(
      { hash: hash(key) },
      { projection: { userId: 1, name: 1, readOnly: 1, projectIds: 1, expiresAt: 1 } }
    )
    if (!entry) return null
    if (isExpired(entry)) return null
    const id = entry._id.toString()
    const now = Date.now()
    if (now - (this.lastTouched.get(id) || 0) > TOUCH_INTERVAL_MS) {
      this.lastTouched.set(id, now)
      this.keys.updateOne({ _id: entry._id }, { $set: { lastUsedAt: new Date(now) } }).catch(err => {
        console.error('Could not update lastUsedAt', err)
      })
    }
    return {
      userId: entry.userId,
      keyId: entry._id,
      name: entry.name,
      readOnly: Boolean(entry.readOnly),
      projectIds: entry.projectIds?.length ? entry.projectIds.map(String) : null,
      expiresAt: entry.expiresAt || null,
    }
  }
}

export function isExpired(key, now = new Date()) {
  return Boolean(key.expiresAt && new Date(key.expiresAt) <= now)
}

/** Short German description of a key's limits, e.g. "Nur lesen · 2 Projekte". */
export function describeScope(key) {
  const parts = [key.readOnly ? t('Nur lesen') : t('Lesen und ändern')]
  const count = key.projectIds?.length || 0
  parts.push(count ? (count === 1 ? t('1 Projekt') : t('{n} Projekte', { n: count })) : t('alle Projekte'))
  return parts.join(' · ')
}

export class KeyError extends Error {}
