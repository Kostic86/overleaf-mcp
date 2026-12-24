// Log of MCP tool calls: who (account and key), when, which tool, on
// which project and path, whether it worked. No file contents, edits or
// chat messages are stored. Entries expire after USAGE_LOG_DAYS days.

import { ObjectId } from 'mongodb'
import { limitMessage } from './rateLimit.js'

const COLLECTION = 'mcpUsage'

// Arguments worth keeping: names of things, never contents
const LOGGED_ARGS = [
  'path', 'file', 'root_file', 'main_tex', 'from', 'to', 'name', 'version', 'from_version',
  'to_version', 'pages', 'dois', 'keys', 'bib_file', 'compiler', 'kind', 'query', 'template', 'library', 'collection', 'include_archived', 'overwrite',
]
const MAX_ARG_LENGTH = 120

// Tools that create projects; hidden from keys limited to some projects
const CREATING_TOOLS = new Set(['create_project', 'copy_project'])

/** The arguments of a call worth logging, shortened. */
export function summariseArgs(args = {}) {
  const out = {}
  for (const key of LOGGED_ARGS) {
    let value = args[key]
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value)) value = value.join(', ')
    if (typeof value === 'object') continue
    value = String(value)
    out[key] = value.length > MAX_ARG_LENGTH ? `${value.slice(0, MAX_ARG_LENGTH - 1)}…` : value
  }
  return out
}

/** First line of an error result, for the log. */
function errorText(result) {
  const text = result?.content?.find(c => c.type === 'text')?.text || ''
  return text.split('\n')[0].slice(0, 300)
}

export class UsageLog {
  constructor(db, { days = 90 } = {}) {
    this.entries = db.collection(COLLECTION)
    this.days = days
  }

  get enabled() {
    return this.days > 0
  }

  async init() {
    if (!this.enabled) return
    const ttl = this.days * 24 * 60 * 60
    try {
      await this.entries.createIndex({ at: 1 }, { expireAfterSeconds: ttl, name: 'at_ttl' })
    } catch (err) {
      // Retention changed: update the TTL of the existing index
      if (err.codeName !== 'IndexOptionsConflict' && err.code !== 85) throw err
      await this.entries.db.command({ collMod: COLLECTION, index: { name: 'at_ttl', expireAfterSeconds: ttl } })
    }
    await this.entries.createIndex({ userId: 1, at: -1 })
    await this.entries.createIndex({ keyId: 1, at: -1 })
  }

  /** Store one call. Never throws: logging must not break a tool call. */
  async record(entry) {
    if (!this.enabled) return
    try {
      await this.entries.insertOne({ at: new Date(), ...entry })
    } catch (err) {
      console.error('Could not write the usage log:', err.message)
    }
  }

  /**
   * Newest entries first. Filter by userId, keyId, tool, errorsOnly, since.
   */
  async list({ userId, keyId, tool, errorsOnly = false, since, limit = 200 } = {}) {
    const query = {}
    if (userId) query.userId = new ObjectId(String(userId))
    if (keyId) query.keyId = keyId === 'server-token' ? 'server-token' : new ObjectId(String(keyId))
    if (tool) query.tool = String(tool)
    if (errorsOnly) query.ok = false
    if (since) query.at = { $gte: since }
    return this.entries.find(query).sort({ at: -1 }).limit(Math.min(limit, 2000)).toArray()
  }

  /** Calls and errors per user id (as string) since a date. */
  async countsByUser(since) {
    const rows = await this.entries
      .aggregate([
        { $match: { at: { $gte: since } } },
        { $group: { _id: '$userId', calls: { $sum: 1 }, errors: { $sum: { $cond: ['$ok', 0, 1] } }, last: { $max: '$at' } } },
      ])
      .toArray()
    return new Map(rows.map(r => [String(r._id), r]))
  }

  async summary(now = new Date()) {
    const day = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    const week = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
    const [calls24h, calls7d, errors7d, users7d, keys7d] = await Promise.all([
      this.entries.countDocuments({ at: { $gte: day } }),
      this.entries.countDocuments({ at: { $gte: week } }),
      this.entries.countDocuments({ at: { $gte: week }, ok: false }),
      this.entries.distinct('userId', { at: { $gte: week } }),
      this.entries.distinct('keyId', { at: { $gte: week } }),
    ])
    return { calls24h, calls7d, errors7d, users7d: users7d.length, keys7d: keys7d.length }
  }
}

/**
 * Make server.registerTool skip tools the key may not use, refuse calls
 * beyond the key's rate limit and log every call. Call before registering
 * the tools.
 *
 * access: { user, key } where key is null for the server token, else
 * { keyId, name, readOnly, projectIds }.
 */
export function instrumentServer(server, { access, usageLog, resolveProject, limiter = null }) {
  const original = server.registerTool.bind(server)
  const key = access.key
  const hidden = []
  server.registerTool = (name, definition, handler) => {
    const readOnlyTool = definition?.annotations?.readOnlyHint === true
    if (key?.readOnly && !readOnlyTool) {
      hidden.push(name)
      return undefined
    }
    if (key?.projectIds && CREATING_TOOLS.has(name)) {
      hidden.push(name)
      return undefined
    }
    const wrapped = async (args, extra) => {
      const started = Date.now()
      const exceeded = limiter?.take(key ? String(key.keyId) : 'server-token', name)
      if (exceeded) {
        const refusal = { content: [{ type: 'text', text: limitMessage(exceeded) }], isError: true }
        // Only the first refusal, or a loop would fill the log
        if (exceeded.first) logCall(started, args, refusal, null).catch(() => {})
        return refusal
      }
      let result
      let thrown = null
      try {
        result = await handler(args, extra)
        return result
      } catch (err) {
        thrown = err
        throw err
      } finally {
        // Not awaited: the answer to the client does not wait for the log
        logCall(started, args, result, thrown).catch(() => {})
      }
    }
    const logCall = async (started, args, result, thrown) => {
      if (!usageLog?.enabled) return
      const ms = Date.now() - started
      const ok = !thrown && !result?.isError
      const projectRef = typeof args?.project === 'string' ? args.project : null
      const project = projectRef && resolveProject ? await resolveProject(projectRef).catch(() => null) : null
      await usageLog.record({
        userId: access.user._id,
        keyId: key ? key.keyId : 'server-token',
        keyName: key ? key.name : 'Server-Token',
        tool: name,
        projectRef,
        projectId: project?._id || null,
        projectName: project?.name || null,
        args: summariseArgs(args),
        ok,
        error: ok ? null : thrown ? thrown.message.slice(0, 300) : errorText(result),
        ms,
      })
    }
    return original(name, definition, wrapped)
  }
  return { hidden }
}
