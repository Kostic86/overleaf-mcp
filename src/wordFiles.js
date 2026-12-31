// Word files sent through an upload link. Overleaf refuses .doc and .docx
// files on the interface this server writes through (its default
// FILE_IGNORE_PATTERN), so they are kept here for read_docx and import_docx
// instead, for a week. Files uploaded in the editor are in the project.

const COLLECTION = 'mcpWordFiles'
const KEEP_DAYS = 7
// One MongoDB document holds at most 16 MB
export const MAX_WORD_FILE_BYTES = 15 * 1024 * 1024

export class WordFileStore {
  /** db: a MongoDB database, or null to keep files in memory only (tests). */
  constructor(db = null) {
    this.collection = db ? db.collection(COLLECTION) : null
    this.memory = new Map()
  }

  async init() {
    if (!this.collection) return
    await this.collection.createIndex({ savedAt: 1 }, { expireAfterSeconds: KEEP_DAYS * 24 * 60 * 60, name: 'savedAt_ttl' })
  }

  async set(projectId, path, buffer, userId) {
    const _id = `${projectId}:${path}`
    if (!this.collection) return void this.memory.set(_id, buffer)
    await this.collection.replaceOne({ _id }, { projectId, path, data: buffer, userId: String(userId), savedAt: new Date() }, { upsert: true })
  }

  /** The file, or null. */
  async get(projectId, path) {
    const _id = `${projectId}:${path}`
    if (!this.collection) return this.memory.get(_id) || null
    const doc = await this.collection.findOne({ _id })
    return doc ? Buffer.from(doc.data.buffer) : null
  }
}

export const KEEP_WORD_FILE_DAYS = KEEP_DAYS
