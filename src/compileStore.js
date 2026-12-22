// The last compile through this server per project: when it ran, its
// status, the LaTeX log and where the compile service keeps the PDF.
//
// Kept in MongoDB, so get_compile_log, view_pdf and download links still
// work after the server restarts. The PDF itself stays with the compile
// service; if it has been cleaned up there, the tools compile again.

const COLLECTION = 'mcpLastCompiles'

// Compile service output is gone long before this anyway
const KEEP_DAYS = 30

// A MongoDB document holds at most 16 MB; LaTeX logs are far smaller, but
// a runaway log is cut to its end, where the errors are
export const MAX_LOG_CHARS = 4 * 1024 * 1024

export function trimLog(logText) {
  const text = String(logText || '')
  if (text.length <= MAX_LOG_CHARS) return text
  return `[… beginning of the log cut, ${text.length - MAX_LOG_CHARS} characters …]\n` + text.slice(-MAX_LOG_CHARS)
}

export class CompileStore {
  /** db: a MongoDB database, or null to keep compiles in memory only (tests). */
  constructor(db = null) {
    this.collection = db ? db.collection(COLLECTION) : null
    this.cache = new Map()
  }

  async init() {
    if (!this.collection) return
    await this.collection.createIndex(
      { savedAt: 1 },
      { expireAfterSeconds: KEEP_DAYS * 24 * 60 * 60, name: 'savedAt_ttl' }
    )
  }

  async set(projectId, { at, status, logText, pdfUrlPath }) {
    const record = { at, status, logText: trimLog(logText), pdfUrlPath: pdfUrlPath || null }
    this.cache.set(projectId, record)
    if (this.collection) {
      try {
        await this.collection.replaceOne(
          { _id: projectId },
          { ...record, savedAt: new Date() },
          { upsert: true }
        )
      } catch (err) {
        // The compile itself worked; it is only not remembered across a restart
        console.error('Could not save the compile result:', err.message)
      }
    }
    return record
  }

  async get(projectId) {
    if (this.cache.has(projectId)) return this.cache.get(projectId)
    if (!this.collection) return null
    const doc = await this.collection.findOne({ _id: projectId })
    if (!doc) return null
    const record = { at: doc.at, status: doc.status, logText: doc.logText || '', pdfUrlPath: doc.pdfUrlPath || null }
    this.cache.set(projectId, record)
    return record
  }
}
