// What admins did on the admin pages: who, when, what, to whose account.
// Entries expire after ADMIN_LOG_DAYS days.

import { ObjectId } from 'mongodb'
import { N } from './i18n.js'

const COLLECTION = 'mcpAdminLog'

export const ADMIN_ACTIONS = {
  'admin-granted': N('Admin-Rechte gegeben'),
  'admin-removed': N('Admin-Rechte entzogen'),
  'key-revoked': N('MCP-Schlüssel widerrufen'),
  'keys-revoked': N('Alle MCP-Schlüssel widerrufen'),
  'password-link': N('Link zum Passwortsetzen erzeugt'),
  'template-added': N('Vorlage hinzugefügt'),
  'template-removed': N('Vorlage entfernt'),
}

export class AdminLog {
  constructor(db, { days = 365 } = {}) {
    this.entries = db.collection(COLLECTION)
    this.days = days
  }

  get enabled() {
    return this.days > 0
  }

  async init() {
    if (!this.enabled) return
    const expireAfterSeconds = this.days * 24 * 60 * 60
    try {
      await this.entries.createIndex({ at: 1 }, { expireAfterSeconds, name: 'at_ttl' })
    } catch (err) {
      // Retention changed: update the TTL of the existing index
      if (err.codeName !== 'IndexOptionsConflict' && err.code !== 85) throw err
      await this.entries.db.command({ collMod: COLLECTION, index: { name: 'at_ttl', expireAfterSeconds } })
    }
    await this.entries.createIndex({ targetId: 1, at: -1 })
  }

  /**
   * Note an action. E-mail addresses are stored too, so that entries stay
   * readable when an account is deleted. Never throws: the action is done.
   */
  async record({ admin, action, target, detail = null }) {
    console.log(`Admin ${admin.email}: ${action} for ${target.email}${detail ? ` (${detail})` : ''}`)
    if (!this.enabled) return
    try {
      await this.entries.insertOne({
        at: new Date(),
        adminId: admin._id,
        adminEmail: admin.email,
        action,
        targetId: target._id,
        targetEmail: target.email,
        detail,
      })
    } catch (err) {
      console.error('Could not write the admin log:', err.message)
    }
  }

  /** Newest first; filter by admin or target (user ids) and action. */
  async list({ adminId, targetId, action, limit = 200 } = {}) {
    const query = {}
    if (adminId) query.adminId = new ObjectId(String(adminId))
    if (targetId) query.targetId = new ObjectId(String(targetId))
    if (action) query.action = String(action)
    return this.entries.find(query).sort({ at: -1 }).limit(Math.min(limit, 2000)).toArray()
  }
}
