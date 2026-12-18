// Personal access keys: each Overleaf user can create keys that act as
// that user. Only a SHA-256 hash of each key is stored.

import { createHash, randomBytes } from 'node:crypto'
import { ObjectId } from 'mongodb'

const COLLECTION = 'mcpAccessKeys'
const PREFIX = 'olmcp_'
export const MAX_KEYS_PER_USER = 20
export const MAX_NAME_LENGTH = 60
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

  /** Create a key. Returns the key itself; it cannot be read again later. */
  async create(userId, name) {
    const count = await this.keys.countDocuments({ userId })
    if (count >= MAX_KEYS_PER_USER) {
      throw new KeyError(`Du hast schon ${MAX_KEYS_PER_USER} Schlüssel. Widerrufe zuerst einen.`)
    }
    const key = PREFIX + randomBytes(32).toString('hex')
    await this.keys.insertOne({
      userId,
      name: String(name || '').trim().slice(0, MAX_NAME_LENGTH) || 'Key',
      hash: hash(key),
      // Shown in the list so people can tell their keys apart
      hint: key.slice(PREFIX.length, PREFIX.length + 6),
      createdAt: new Date(),
      lastUsedAt: null,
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

  /** The user id a key belongs to, or null. */
  async verify(key) {
    if (!looksLikeKey(key)) return null
    const entry = await this.keys.findOne({ hash: hash(key) }, { projection: { userId: 1 } })
    if (!entry) return null
    const id = entry._id.toString()
    const now = Date.now()
    if (now - (this.lastTouched.get(id) || 0) > TOUCH_INTERVAL_MS) {
      this.lastTouched.set(id, now)
      this.keys.updateOne({ _id: entry._id }, { $set: { lastUsedAt: new Date(now) } }).catch(err => {
        console.error('Could not update lastUsedAt', err)
      })
    }
    return entry.userId
  }
}

export class KeyError extends Error {}
