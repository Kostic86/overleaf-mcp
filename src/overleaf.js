// Client for the internal services of an Overleaf Community Edition instance.
//
// This module talks to:
//   - MongoDB              project metadata and file trees (read only)
//   - document-updater     live document content (read and write, the same
//                          path the editor uses, so open editors update live)
//   - web private API      creating, replacing and deleting files by path
//                          (the Dropbox sync endpoints, attributed to the user),
//                          creating projects, project ZIP export
//   - filestore            binary file content
//   - CLSI                 compiling
//   - CLSI nginx           compile output (PDF, log)
//   - chat                 the project chat
//   - Redis                live notices to open editors, as web sends them

import { randomBytes } from 'node:crypto'
import { MongoClient, ObjectId } from 'mongodb'
import { createClient as createRedisClient } from 'redis'
import { applyTextOp, docHash, textOp } from './textops.js'

export class OverleafError extends Error {}

function rejected(message) {
  const hint = /ranges are too large|too many comments or tracked changes/.test(message)
    ? ' A document holds at most 2000 tracked changes (and 3 MB of them): accept or reject some, or make the change in smaller steps.'
    : ''
  return new OverleafError(`Overleaf rejected the change: ${message}. Nothing was changed.${hint}`)
}

/** The edit never reached document-updater; nothing was changed. */
class EditNotProcessedError extends Error {}

// How long to wait for document-updater to confirm an edit
const EDIT_CONFIRM_MS = 10000
// After document-updater reported an error for the document
const EDIT_ERROR_GRACE_MS = 1500

const ACCESS_FIELDS = [
  ['owner_ref', 'owner'],
  ['collaberator_refs', 'readAndWrite'],
  ['tokenAccessReadAndWrite_refs', 'readAndWrite'],
  ['reviewer_refs', 'review'],
  ['readOnly_refs', 'readOnly'],
  ['tokenAccessReadOnly_refs', 'readOnly'],
]

export const WRITE_LEVELS = new Set(['owner', 'readAndWrite'])

// Password links made on the admin page are valid this long, like the ones
// Overleaf sends from /admin/register
const PASSWORD_LINK_DAYS = 7

export function neverLoggedIn(user) {
  return !user.lastLoggedIn && !user.loginCount
}

/** Number of people with access to a project, the owner included. */
function countMembers(project) {
  const ids = new Set()
  for (const [field] of ACCESS_FIELDS) {
    const value = project[field]
    for (const id of Array.isArray(value) ? value : value ? [value] : []) ids.add(String(id))
  }
  return ids.size
}

const VALID_COMPILERS = ['pdflatex', 'latex', 'xelatex', 'lualatex']

const PROJECT_LIST_PROJECTION = {
  name: 1,
  lastUpdated: 1,
  owner_ref: 1,
  archived: 1,
  trashed: 1,
  ...Object.fromEntries(ACCESS_FIELDS.map(([field]) => [field, 1])),
}

/** Normalise a project path: no leading slash, no empty or relative parts. */
export function normalisePath(path) {
  const parts = String(path)
    .replace(/\\/g, '/')
    .split('/')
    .filter(part => part !== '' && part !== '.')
  if (parts.length === 0) {
    throw new OverleafError('Empty path')
  }
  if (parts.some(part => part === '..')) {
    throw new OverleafError(`Invalid path: ${path}`)
  }
  return parts.join('/')
}

function idEquals(a, b) {
  return a != null && b != null && a.toString() === b.toString()
}

function includesId(list, id) {
  if (!Array.isArray(list)) return false
  return list.some(entry => idEquals(entry, id))
}

async function checkResponse(res, what) {
  if (!res.ok) {
    let body = ''
    try {
      body = (await res.text()).slice(0, 500)
    } catch {}
    throw new OverleafError(
      `${what} failed: HTTP ${res.status}${body ? ` – ${body}` : ''}`
    )
  }
  return res
}

/** Whether op turns text into expected (a check on an operation built elsewhere). */
function opGives(text, op, expected) {
  try {
    return applyTextOp(text, op) === expected
  } catch {
    return false
  }
}

// Waits before trying a compile again that the CLSI turned down because
// another one runs (about one minute in all)
const CLSI_BUSY_RETRY_MS = [1000, 2000, 4000, 8000, 15000, 15000, 15000]

function toObjectId(id) {
  return id instanceof ObjectId ? id : new ObjectId(String(id))
}

export class Overleaf {
  constructor(config) {
    this.config = config
    this.mongo = new MongoClient(config.mongoUrl)
    this.db = null
    this.userId = null
    this.blobUrlCache = new Map()
    // Shared by all views from forUser(), which only set their own userId
    this.shared = { redis: null, redisConnecting: null, eventCount: 0, clsiQueues: new Map() }
  }

  async connect() {
    await this.mongo.connect()
    this.db = this.mongo.db()
  }

  /** Id of the Overleaf user with this (primary or secondary) email, or null. */
  async findUserIdByEmail(email) {
    const user = await this.db
      .collection('users')
      .findOne(
        { $or: [{ email: email.toLowerCase() }, { 'emails.email': email.toLowerCase() }] },
        { projection: { _id: 1 } }
      )
    return user ? user._id : null
  }

  /** The user's id and primary email, or null if the user no longer exists. */
  async getUser(userId) {
    return this.db
      .collection('users')
      .findOne(
        { _id: toObjectId(userId) },
        { projection: { _id: 1, email: 1, first_name: 1, last_name: 1, isAdmin: 1 } }
      )
  }

  /**
   * Every Overleaf account with the number of projects it owns and the
   * number shared with it (as collaborator, reviewer, read-only or by link),
   * newest first. For the admin page.
   */
  async listAllUsers() {
    const memberFields = ACCESS_FIELDS.map(([field]) => field).filter(field => field !== 'owner_ref')
    const [users, owners, members] = await Promise.all([
      this.db
        .collection('users')
        .aggregate([
          {
            $project: {
              email: 1,
              first_name: 1,
              last_name: 1,
              isAdmin: 1,
              signUpDate: 1,
              lastLoggedIn: 1,
              lastActive: 1,
              loginCount: 1,
            },
          },
          { $sort: { signUpDate: -1, _id: -1 } },
        ])
        .toArray(),
      this.db
        .collection('projects')
        .aggregate([{ $group: { _id: '$owner_ref', count: { $sum: 1 } } }])
        .toArray(),
      // A member can sit in several fields of one project; count it once
      this.db
        .collection('projects')
        .aggregate([
          {
            $project: {
              owner_ref: 1,
              members: { $setUnion: memberFields.map(field => ({ $ifNull: [`$${field}`, []] })) },
            },
          },
          { $unwind: '$members' },
          { $match: { $expr: { $ne: ['$members', '$owner_ref'] } } },
          { $group: { _id: '$members', count: { $sum: 1 } } },
        ])
        .toArray(),
    ])
    const counts = list => new Map(list.filter(o => o._id).map(o => [o._id.toString(), o.count]))
    const projectCounts = counts(owners)
    const sharedCounts = counts(members)
    return users.map(u => ({
      ...u,
      projectCount: projectCounts.get(u._id.toString()) || 0,
      sharedProjectCount: sharedCounts.get(u._id.toString()) || 0,
    }))
  }

  // ---------------------------------------------------------------------
  // Administration (only used by the admin pages)
  // ---------------------------------------------------------------------

  /** One account with the fields the admin page shows, or null. */
  async getUserDetails(userId) {
    if (!ObjectId.isValid(String(userId))) return null
    return this.db.collection('users').findOne(
      { _id: new ObjectId(String(userId)) },
      {
        projection: {
          email: 1,
          emails: 1,
          first_name: 1,
          last_name: 1,
          isAdmin: 1,
          signUpDate: 1,
          lastLoggedIn: 1,
          lastActive: 1,
          loginCount: 1,
          lastLoginIp: 1,
        },
      }
    )
  }

  /** Projects the user owns or is a member of, with the user's access. */
  async listProjectsOfUser(userId) {
    const id = toObjectId(userId)
    const scoped = this.forUser(id)
    const or = ACCESS_FIELDS.map(([field]) => ({ [field]: id }))
    const projects = await this.db
      .collection('projects')
      .find({ $or: or }, { projection: PROJECT_LIST_PROJECTION })
      .sort({ lastUpdated: -1 })
      .toArray()
    const owners = await this.getUsersById(projects.map(p => p.owner_ref))
    return projects.map(p => ({
      id: p._id.toString(),
      name: p.name,
      access: scoped.accessLevel(p),
      lastUpdated: p.lastUpdated || null,
      owner: owners.get(String(p.owner_ref)) || null,
      members: countMembers(p),
      trashed: includesId(p.trashed, id),
      archived: scoped._isArchived(p),
    }))
  }

  /**
   * Every project with owner, members, size and activity, for the admin
   * page. Sizes: current documents and files ("size") and everything the
   * history keeps, older versions included ("storedBytes").
   */
  async listAllProjects() {
    const projects = await this.db
      .collection('projects')
      .find(
        {},
        {
          projection: {
            ...PROJECT_LIST_PROJECTION,
            lastUpdatedBy: 1,
            lastOpened: 1,
            rootFolder: 1,
            'overleaf.history.id': 1,
            publicAccesLevel: 1,
          },
        }
      )
      .toArray()
    const [docSizes, blobs, owners] = await Promise.all([
      this.db
        .collection('docs')
        .aggregate([
          { $match: { deleted: { $ne: true } } },
          {
            $group: {
              _id: '$project_id',
              bytes: {
                $sum: {
                  $reduce: {
                    input: { $ifNull: ['$lines', []] },
                    initialValue: 0,
                    in: { $add: ['$$value', { $strLenBytes: { $toString: '$$this' } }, 1] },
                  },
                },
              },
            },
          },
        ])
        .toArray(),
      this.db
        .collection('projectHistoryBlobs')
        .aggregate([
          { $project: { list: { $objectToArray: { $ifNull: ['$blobs', {}] } } } },
          { $unwind: '$list' },
          { $unwind: '$list.v' },
          { $project: { h: '$list.v.h', b: '$list.v.b' } },
        ])
        .toArray(),
      this.getUsersById(projects.flatMap(p => [p.owner_ref, p.lastUpdatedBy])),
    ])
    const docBytes = new Map(docSizes.map(d => [String(d._id), d.bytes]))
    // Blob sizes per history id and hash, and totals per history id
    const blobSize = new Map()
    const storedBytes = new Map()
    for (const blob of blobs) {
      const historyId = String(blob._id)
      const hash = Buffer.from(blob.h.buffer ?? blob.h).toString('hex')
      blobSize.set(`${historyId}:${hash}`, blob.b || 0)
      storedBytes.set(historyId, (storedBytes.get(historyId) || 0) + (blob.b || 0))
    }
    return projects.map(p => {
      const entries = this.tree(p)
      const historyId = String(p.overleaf?.history?.id ?? '')
      const files = entries.filter(e => e.type === 'file')
      const fileBytes = files.reduce((sum, f) => sum + (blobSize.get(`${historyId}:${f.hash}`) || 0), 0)
      const ownerTrashed = includesId(p.trashed, p.owner_ref)
      const ownerArchived = Array.isArray(p.archived) ? includesId(p.archived, p.owner_ref) : p.archived === true
      return {
        id: p._id.toString(),
        name: p.name,
        owner: owners.get(String(p.owner_ref)) || null,
        ownerId: p.owner_ref ? String(p.owner_ref) : null,
        members: countMembers(p),
        linkSharing: p.publicAccesLevel === 'tokenBased',
        docs: entries.filter(e => e.type === 'doc').length,
        files: files.length,
        size: (docBytes.get(p._id.toString()) || 0) + fileBytes,
        storedBytes: storedBytes.get(historyId) || 0,
        created: p._id.getTimestamp(),
        lastUpdated: p.lastUpdated || null,
        lastUpdatedBy: owners.get(String(p.lastUpdatedBy)) || null,
        lastOpened: p.lastOpened || null,
        state: ownerTrashed ? 'trashed' : ownerArchived ? 'archived' : 'active',
      }
    })
  }

  /** Number of projects that were deleted and can still be restored by Overleaf. */
  async countDeletedProjects() {
    return this.db.collection('deletedProjects').countDocuments({ project: { $ne: null } })
  }

  async setAdmin(userId, isAdmin) {
    await this.db
      .collection('users')
      .updateOne({ _id: toObjectId(userId) }, { $set: { isAdmin: Boolean(isAdmin) } })
  }

  /**
   * A link with which the user sets a new password, as Overleaf makes them
   * in OneTimeTokenHandler (use "password", valid for a week like the ones
   * from /admin/register). Accounts that never logged in get the
   * activation page, the others the password reset page.
   */
  async createPasswordLink(user, siteUrl) {
    const token = randomBytes(32).toString('hex')
    const createdAt = new Date()
    const expiresAt = new Date(createdAt.getTime() + PASSWORD_LINK_DAYS * 24 * 60 * 60 * 1000)
    await this.db.collection('tokens').insertOne({
      use: 'password',
      token,
      data: { user_id: user._id.toString(), email: user.email },
      createdAt,
      expiresAt,
    })
    const url = neverLoggedIn(user)
      ? `${siteUrl}/user/activate?token=${token}&user_id=${user._id}`
      : `${siteUrl}/user/password/set?passwordResetToken=${token}&email=${encodeURIComponent(user.email)}`
    return { url, expiresAt }
  }

  /** Unused, unexpired password links per user id (as string). */
  async openPasswordLinks(userIds) {
    const rows = await this.db
      .collection('tokens')
      .aggregate([
        {
          $match: {
            use: 'password',
            'data.user_id': { $in: userIds.map(String) },
            expiresAt: { $gt: new Date() },
            usedAt: { $exists: false },
          },
        },
        { $group: { _id: '$data.user_id', count: { $sum: 1 }, expiresAt: { $max: '$expiresAt' } } },
      ])
      .toArray()
    return new Map(rows.map(r => [r._id, { count: r.count, expiresAt: r.expiresAt }]))
  }

  /**
   * A view of this instance that acts as the given user. It shares the
   * database connection and caches; only the user differs.
   */
  forUser(userId, limits = null) {
    const scoped = Object.create(this)
    scoped.userId = toObjectId(userId)
    // Limits of a personal key: { readOnly, projectIds }. On top of the
    // user's own rights; null for the server token and the admin pages.
    scoped.limits = limits
      ? {
          readOnly: Boolean(limits.readOnly),
          projectIds: limits.projectIds?.length ? new Set(limits.projectIds.map(String)) : null,
        }
      : null
    return scoped
  }

  /** Whether the key in use may see this project at all. */
  keyAllowsProject(projectId) {
    return !this.limits?.projectIds || this.limits.projectIds.has(String(projectId))
  }

  /** Refuse changes to a project the key may not change. */
  assertKeyMayChange(projectId) {
    if (!this.keyAllowsProject(projectId)) {
      throw new OverleafError(`Project not found: ${projectId}`)
    }
    if (this.limits?.readOnly) {
      throw new OverleafError('This key is read-only. Create a key with write access on /mcp/keys to make changes.')
    }
  }

  /** Refuse creating projects with a read-only or project-limited key. */
  assertKeyMayCreate() {
    if (this.limits?.readOnly) {
      throw new OverleafError('This key is read-only and cannot create projects.')
    }
    if (this.limits?.projectIds) {
      throw new OverleafError('This key is limited to some projects and cannot create new ones.')
    }
  }

  async close() {
    await this.shared.redis?.quit().catch(() => {})
    await this.mongo.close()
  }

  // ---------------------------------------------------------------------
  // Projects and access
  // ---------------------------------------------------------------------

  accessLevel(project) {
    for (const [field, level] of ACCESS_FIELDS) {
      const value = project[field]
      if (Array.isArray(value) ? includesId(value, this.userId) : idEquals(value, this.userId)) {
        return level
      }
    }
    return null
  }

  async listProjects({ query, includeArchived = false } = {}) {
    const or = ACCESS_FIELDS.map(([field]) => ({ [field]: this.userId }))
    const projects = await this.db
      .collection('projects')
      .find({ $or: or }, { projection: PROJECT_LIST_PROJECTION })
      .sort({ lastUpdated: -1 })
      .toArray()
    const needle = query ? query.toLowerCase() : null
    return projects
      .filter(p => this.keyAllowsProject(p._id))
      .filter(p => includeArchived || !includesId(p.trashed, this.userId))
      .filter(p => includeArchived || !this._isArchived(p))
      .filter(p => !needle || p.name.toLowerCase().includes(needle))
      .map(p => ({
        id: p._id.toString(),
        name: p.name,
        access: this.accessLevel(p),
        lastUpdated: p.lastUpdated?.toISOString?.() ?? null,
        archived: this._isArchived(p),
        trashed: includesId(p.trashed, this.userId),
      }))
  }

  _isArchived(project) {
    if (Array.isArray(project.archived)) {
      return includesId(project.archived, this.userId)
    }
    return project.archived === true
  }

  /**
   * Find a project by id or exact name and check that the user can access it.
   * Returns the full project document.
   */
  async getProject(ref, { write = false } = {}) {
    if (!ref) throw new OverleafError('No project given')
    const projects = this.db.collection('projects')
    let project = null
    if (/^[0-9a-f]{24}$/i.test(ref)) {
      project = await projects.findOne({ _id: new ObjectId(ref) })
    }
    if (!project) {
      const or = ACCESS_FIELDS.map(([field]) => ({ [field]: this.userId }))
      const matches = (await projects.find({ name: ref, $or: or }).toArray()).filter(p =>
        this.keyAllowsProject(p._id)
      )
      if (matches.length > 1) {
        throw new OverleafError(
          `Several projects are called "${ref}". Use the project id instead.`
        )
      }
      project = matches[0] || null
    }
    if (!project) {
      throw new OverleafError(`Project not found: ${ref}`)
    }
    const access = this.accessLevel(project)
    if (!access || !this.keyAllowsProject(project._id)) {
      throw new OverleafError(`Project not found: ${ref}`)
    }
    if (write) this.assertKeyMayChange(project._id)
    if (write && !WRITE_LEVELS.has(access)) {
      throw new OverleafError(
        `You have ${access} access to "${project.name}" and cannot change it`
      )
    }
    project._access = access
    return project
  }

  /** Flatten the project's folder tree into a list of entries with paths. */
  tree(project) {
    const entries = []
    const walk = (folder, prefix) => {
      for (const doc of folder.docs || []) {
        entries.push({
          type: 'doc',
          path: prefix + doc.name,
          id: doc._id.toString(),
        })
      }
      for (const file of folder.fileRefs || []) {
        entries.push({
          type: 'file',
          path: prefix + file.name,
          id: file._id.toString(),
          hash: file.hash,
          created: file.created,
        })
      }
      for (const sub of folder.folders || []) {
        entries.push({
          type: 'folder',
          path: prefix + sub.name,
          id: sub._id.toString(),
        })
        walk(sub, prefix + sub.name + '/')
      }
    }
    if (project.rootFolder?.[0]) walk(project.rootFolder[0], '')
    return entries
  }

  findEntry(project, path) {
    const normalised = normalisePath(path)
    return this.tree(project).find(entry => entry.path === normalised) || null
  }

  rootDocPath(project) {
    const entries = this.tree(project)
    if (project.rootDoc_id) {
      const root = entries.find(e => e.type === 'doc' && e.id === project.rootDoc_id.toString())
      if (root) return root.path
    }
    const docs = entries.filter(e => e.type === 'doc')
    if (docs.some(e => e.path === 'main.tex')) return 'main.tex'
    if (docs.length === 1) return docs[0].path
    return null
  }

  /**
   * Set the project's main document. Overleaf does the same: a single Mongo
   * update after checking the extension. Open editors pick it up on reload.
   */
  async setMainDocument(project, path) {
    this.assertKeyMayChange(project._id)
    const entry = this.findEntry(project, path)
    if (!entry || entry.type !== 'doc') {
      throw new OverleafError(`Document not found: ${path}`)
    }
    if (!/\.(tex|ltx|rtex|rnw)$/i.test(entry.path)) {
      throw new OverleafError('The main document must be a .tex file')
    }
    await this.db
      .collection('projects')
      .updateOne({ _id: project._id }, { $set: { rootDoc_id: new ObjectId(entry.id) } })
    return entry.path
  }

  /**
   * Move a project to this user's Overleaf trash, or take it out again.
   * Overleaf does the same in ProjectDeleter.trashProject / untrashProject:
   * the trash is a per-user list on the project, so other members keep
   * seeing it, and the user can restore it from the Trash in the project
   * list. Nothing is deleted.
   */
  async setTrashed(project, trashed) {
    this.assertKeyMayChange(project._id)
    const userId = toObjectId(this.userId)
    const update = trashed
      ? { $addToSet: { trashed: userId } }
      : { $pull: { trashed: userId } }
    // A trashed project is not also archived for the same user. Very old
    // projects keep `archived` as a boolean, which $pull cannot handle.
    if (trashed && Array.isArray(project.archived)) {
      update.$pull = { archived: userId }
    }
    await this.db.collection('projects').updateOne({ _id: project._id }, update)
  }

  isTrashed(project) {
    return includesId(project.trashed, this.userId)
  }

  /**
   * Whether the user may use the project chat. Overleaf allows it for all
   * members but not for people who only joined with a read-only link.
   */
  canChat(project) {
    const access = this.accessLevel(project)
    if (!access) return false
    if (access !== 'readOnly') return true
    return includesId(project.readOnly_refs, this.userId)
  }

  // ---------------------------------------------------------------------
  // Project chat (chat service) and live notices (Redis)
  // ---------------------------------------------------------------------

  /** Messages of the project chat, newest first, as the chat service sends them. */
  async getChatMessages(projectId, { limit = 50, before } = {}) {
    const url = new URL(`${this.config.chatUrl}/project/${projectId}/messages`)
    url.searchParams.set('limit', String(limit))
    if (before) url.searchParams.set('before', String(before))
    const res = await fetch(url)
    await checkResponse(res, 'Reading the chat')
    return await res.json()
  }

  /**
   * Post to the project chat as the user and show it in open editors, as
   * ChatController.sendMessage in Overleaf does. Returns the message and
   * whether open editors were notified.
   */
  async sendChatMessage(projectId, content) {
    this.assertKeyMayChange(projectId)
    const res = await fetch(`${this.config.chatUrl}/project/${projectId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: this.userId.toString(), content }),
    })
    await checkResponse(res, 'Sending the chat message')
    const message = await res.json()
    message.user = await this._personalInfo()
    const live = await this.publishEditorEvent(projectId, 'new-chat-message', message)
    return { message, live }
  }

  // ---------------------------------------------------------------------
  // Comments of the review panel (chat threads, anchored in the documents)
  // ---------------------------------------------------------------------

  /** The user as the editor shows authors: { id, first_name, last_name, email }. */
  async _personalInfo() {
    const user = await this.getUser(this.userId)
    const info = { id: this.userId.toString() }
    for (const key of ['first_name', 'last_name', 'email']) {
      if (user?.[key]) info[key] = user[key]
    }
    return info
  }

  /** All comment threads of a project: { threadId: { messages, resolved, … } }. */
  async getThreads(projectId) {
    const res = await fetch(`${this.config.chatUrl}/project/${projectId}/threads`)
    await checkResponse(res, 'Reading the comments')
    return await res.json()
  }

  /** Add a message to a comment thread (a reply, or the first message of a new one). */
  async sendCommentMessage(projectId, threadId, content) {
    this.assertKeyMayChange(projectId)
    const res = await fetch(`${this.config.chatUrl}/project/${projectId}/thread/${threadId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: this.userId.toString(), content }),
    })
    await checkResponse(res, 'Sending the comment')
    const message = await res.json()
    message.user = await this._personalInfo()
    const live = await this.publishEditorEvent(projectId, 'new-comment', threadId, message)
    return { message, live }
  }

  /**
   * Anchor a new comment thread on text of a document, the way the editor
   * does: the first message goes to chat, then a comment operation
   * ({ c, p, t }) to document-updater. The text itself does not change.
   */
  async addComment(projectId, docId, { position, quote, content }) {
    this.assertKeyMayChange(projectId)
    const doc = await this.getDoc(projectId, docId)
    const text = doc.lines.join('\n')
    if (text.slice(position, position + quote.length) !== quote) {
      throw new OverleafError('The document changed meanwhile; read it again. Nothing was added.')
    }
    if (!(doc.type == null || doc.type === 'sharejs-text-ot') || !Number.isInteger(doc.version)) {
      throw new OverleafError('Comments cannot be added to this document from here. Nothing was added.')
    }
    // Like RangesTracker.generateId: an 18-digit seed, then 000001
    const threadId =
      Math.floor(Date.now() / 1000).toString(16).padStart(8, '0') + randomBytes(5).toString('hex') + '000001'
    await this.sendCommentMessage(projectId, threadId, content)
    try {
      await this.submitTextOp(projectId, docId, doc.version, [{ c: quote, p: position, t: threadId }], docHash(text), false, {
        confirmStored: true,
      })
    } catch (err) {
      // A message without its place in the text would show nowhere: take it back
      await fetch(`${this.config.chatUrl}/project/${projectId}/thread/${threadId}`, { method: 'DELETE' }).catch(() => {})
      if (err instanceof EditNotProcessedError) {
        throw new OverleafError(`The comment could not be added (${err.message}). Nothing was added.`)
      }
      throw err
    }
    return threadId
  }

  /** Mark a comment thread as resolved, or open it again, in chat and in the document. */
  async setThreadResolved(projectId, docId, threadId, resolved) {
    this.assertKeyMayChange(projectId)
    const userId = this.userId.toString()
    const action = resolved ? 'resolve' : 'reopen'
    const post = async (url, what) =>
      checkResponse(
        await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: userId }),
        }),
        what
      )
    // Same order as Overleaf's own controller: chat first, then the document
    await post(`${this.config.chatUrl}/project/${projectId}/thread/${threadId}/${action}`, `Marking the comment (${action})`)
    await post(
      `${this.config.docUpdaterUrl}/project/${projectId}/doc/${docId}/comment/${threadId}/${action}`,
      `Marking the comment in the document (${action})`
    )
    return resolved
      ? this.publishEditorEvent(projectId, 'resolve-thread', threadId, await this._personalInfo())
      : this.publishEditorEvent(projectId, 'reopen-thread', threadId)
  }

  /** Users by id (as string) with name and email, for showing authors. */
  /** Accept tracked changes: the text stays as it is, the marks go. */
  async acceptChanges(projectId, docId, changeIds) {
    this.assertKeyMayChange(projectId)
    const res = await fetch(`${this.config.docUpdaterUrl}/project/${projectId}/doc/${docId}/change/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ change_ids: changeIds }),
    })
    await checkResponse(res, 'Accepting the changes')
    return this.publishEditorEvent(projectId, 'accept-changes', docId, changeIds)
  }

  /** Reject tracked changes with the operation of rejectOp, for doc as read. */
  async rejectChanges(projectId, docId, doc, op) {
    this.assertKeyMayChange(projectId)
    if (!(doc.type == null || doc.type === 'sharejs-text-ot') || !Number.isInteger(doc.version)) {
      throw new OverleafError('Changes of this document cannot be rejected from here. Nothing was changed.')
    }
    const newText = applyTextOp(doc.lines.join('\n'), op)
    try {
      await this.submitTextOp(projectId, docId, doc.version, op, docHash(newText))
    } catch (err) {
      // Never write the whole text instead: the marks would stay behind
      if (!(err instanceof EditNotProcessedError)) throw err
      throw new OverleafError(`The changes could not be rejected (${err.message}). Nothing was changed.`)
    }
  }

  async getUsersById(ids) {
    const objectIds = [...new Set(ids.filter(Boolean).map(String))]
      .filter(id => ObjectId.isValid(id))
      .map(id => new ObjectId(id))
    if (!objectIds.length) return new Map()
    const users = await this.db
      .collection('users')
      .find({ _id: { $in: objectIds } }, { projection: { email: 1, first_name: 1, last_name: 1 } })
      .toArray()
    return new Map(users.map(u => [u._id.toString(), u]))
  }

  async _redis() {
    const shared = this.shared
    if (shared.redis?.isReady) return shared.redis
    if (!shared.redisConnecting) {
      const client = createRedisClient({
        url: this.config.redisUrl,
        socket: { connectTimeout: 3000, reconnectStrategy: retries => Math.min(retries * 500, 5000) },
      })
      client.on('error', err => console.error('Redis:', err.message))
      shared.redisConnecting = Promise.race([
        client.connect(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Redis connect timeout')), 3000)),
      ])
        .then(() => {
          shared.redis = client
          return client
        })
        .catch(err => {
          client.destroy?.()
          throw err
        })
        .finally(() => {
          shared.redisConnecting = null
        })
    }
    return shared.redisConnecting
  }

  /**
   * Send an event to everybody who has the project open, the way web's
   * EditorRealTimeController does. Best effort: returns false on failure.
   */
  async publishEditorEvent(roomId, message, ...payload) {
    try {
      const redis = await this._redis()
      const id = `mcp:${randomBytes(4).toString('hex')}-${this.shared.eventCount++}`
      await redis.publish(
        'editor-events',
        JSON.stringify({ room_id: roomId, message, payload, _id: id })
      )
      return true
    } catch (err) {
      console.error('Could not notify open editors:', err.message)
      return false
    }
  }

  // ---------------------------------------------------------------------
  // Documents (document-updater)
  // ---------------------------------------------------------------------

  /** { lines, version, type, … }; with fromVersion also the ops since then. */
  async getDoc(projectId, docId, { fromVersion } = {}) {
    const query = fromVersion != null ? `?fromVersion=${Number(fromVersion)}` : ''
    const res = await fetch(
      `${this.config.docUpdaterUrl}/project/${projectId}/doc/${docId}${query}`
    )
    await checkResponse(res, 'Reading document')
    return await res.json()
  }

  /**
   * Whether a change to this project is to be recorded as a tracked change:
   * what the caller asks for, else the mode the user chose in the editor
   * ("Reviewing"), as Overleaf itself does for changes from outside.
   */
  wantsTrackChanges(project, requested) {
    const state = project.track_changes
    const mode = state === true || state?.[this.userId.toString()] === true
    if (this.config.trackChanges) return requested ?? mode
    if (requested) {
      throw new OverleafError(
        'Track changes are not set up on this server (TRACK_CHANGES), so nobody might see or accept the change. ' +
          'Nothing was changed. Leave track_changes out to edit directly.'
      )
    }
    return false
  }

  async getDocText(projectId, docId) {
    const doc = await this.getDoc(projectId, docId)
    return doc.lines.join('\n')
  }

  async setDocText(projectId, docId, text) {
    this.assertKeyMayChange(projectId)
    const res = await fetch(
      `${this.config.docUpdaterUrl}/project/${projectId}/doc/${docId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lines: text.split('\n'),
          source: this.config.suppressExternalNotice
            ? 'git-bridge'
            : this.config.updateSource,
          user_id: this.userId.toString(),
          undoing: false,
        }),
      }
    )
    if (res.status === 406) {
      throw new OverleafError('Document is too large')
    }
    await checkResponse(res, 'Writing document')
  }

  /** Give a document a completely new content; says whether that was tracked. */
  async replaceDocText(project, docId, text, trackChangesRequested) {
    const projectId = project._id.toString()
    const trackChanges = this.wantsTrackChanges(project, trackChangesRequested)
    if (trackChanges) {
      await this.changeDocText(projectId, docId, await this.getDoc(projectId, docId), text, null, { trackChanges })
    } else {
      await this.setDocText(projectId, docId, text)
    }
    return trackChanges
  }

  /**
   * Change a document from the content read with getDoc to newText.
   *
   * The change goes to Overleaf as an operation on the version that was
   * read, the way the editor sends keystrokes. Overleaf merges it with
   * whatever others typed since then, so nothing they type is lost, and
   * open editors show the change like a collaborator's typing.
   *
   * Falls back to setDocText (which can lose a keystroke typed in the
   * same moment) when the document is not a plain text OT document, when
   * Redis cannot be reached, or when document-updater does not take
   * operations this way (another Overleaf version, OT_EDITS=false).
   *
   * knownOp, if given, is the operation the caller built itself (edit_file
   * knows where its replacements go); it is used when it does produce
   * newText, so the whole document need not be compared.
   *
   * With trackChanges the operation is marked as a tracked change of the
   * user. There is no fallback then: rather no change than an unmarked one.
   */
  async changeDocText(projectId, docId, doc, newText, knownOp = null, { trackChanges = false } = {}) {
    this.assertKeyMayChange(projectId)
    const oldText = doc.lines.join('\n')
    if (oldText === newText) return 'unchanged'
    const canUseOt =
      this.config.otEdits !== false &&
      !this.shared.otUnavailable &&
      (doc.type == null || doc.type === 'sharejs-text-ot') &&
      Number.isInteger(doc.version)
    if (canUseOt) {
      try {
        const op = knownOp && opGives(oldText, knownOp, newText) ? knownOp : textOp(oldText, newText)
        await this.submitTextOp(projectId, docId, doc.version, op, docHash(newText), trackChanges)
        return 'ot'
      } catch (err) {
        if (!(err instanceof EditNotProcessedError)) throw err
        if (err.permanent) {
          this.shared.otUnavailable = true
          console.error(`Edits as operations do not work here (${err.message}); writing whole documents from now on`)
        } else {
          console.error(`Edit as operation not possible (${err.message}); writing the whole document`)
        }
      }
    }
    if (trackChanges) {
      throw new OverleafError('The change could not be recorded as a tracked change. Nothing was changed.')
    }
    await this.setDocText(projectId, docId, newText)
    return 'set'
  }

  /**
   * Queue a ShareJS text op for document-updater the way real-time does for
   * the editor (Overleaf 6.3: per-project queue, results on editor-events)
   * and wait until it is applied.
   */
  async submitTextOp(projectId, docId, version, op, hash, trackChanges = false, { confirmStored = trackChanges } = {}) {
    let redis
    try {
      redis = await this._redis()
    } catch (err) {
      throw new EditNotProcessedError(`Redis: ${err.message}`)
    }
    const source = `overleaf-mcp-${randomBytes(8).toString('hex')}`
    const update = JSON.stringify({
      doc: docId,
      op,
      v: version,
      hash,
      meta: {
        source,
        user_id: this.userId.toString(),
        // Seed for the ids of the tracked changes: 18 hex digits, time and
        // chance. Not the start of an ObjectId, which repeats within a second.
        ...(trackChanges && {
          tc: Math.floor(Date.now() / 1000).toString(16).padStart(8, '0') + randomBytes(5).toString('hex'),
        }),
      },
    })
    const queueKey = `PendingProjectUpdates:{${projectId}}`

    const subscriber = redis.duplicate()
    subscriber.on('error', () => {})
    let settle
    let errorMessage = null
    const outcome = new Promise(resolve => (settle = resolve))
    let timer = setTimeout(() => settle('timeout'), this.config.editConfirmMs ?? EDIT_CONFIRM_MS)
    const listener = message => {
      let data
      try {
        data = JSON.parse(message)
      } catch {
        return
      }
      if (data.doc_id !== docId) return
      if (data.op?.meta?.source === source) {
        // document-updater announces the op before it stores it. Storing
        // fails when the document's tracked changes grow too large (over
        // 2000, or 3 MB): then an error follows and nothing is kept. Only
        // tracked changes and comments add to them, so only those are checked.
        settle(confirmStored ? 'announced' : 'applied')
      } else if (data.error && !errorMessage) {
        // Maybe ours, maybe someone else's: look again shortly
        errorMessage = data.error
        clearTimeout(timer)
        timer = setTimeout(() => settle('timeout'), this.config.editErrorGraceMs ?? EDIT_ERROR_GRACE_MS)
      }
    }
    try {
      try {
        await subscriber.connect()
        await subscriber.subscribe(['editor-events', `editor-events:${projectId}`], listener)
        // Same order as real-time: the update first, then the project marker
        await redis.rPush(queueKey, update)
        await redis.rPush('pending-updates-list', projectId)
      } catch (err) {
        await redis.lRem(queueKey, 1, update).catch(() => {})
        throw new EditNotProcessedError(`Redis: ${err.message}`)
      }
      const result = await outcome
      if (result === 'applied') return
      if (result === 'announced') {
        const until = performance.now() + (this.config.editConfirmMs ?? EDIT_CONFIRM_MS)
        while (performance.now() < until) {
          const failed = errorMessage
          if (await this._opWasApplied(projectId, docId, version, source)) return
          if (failed) throw rejected(failed)
          await new Promise(resolve => setTimeout(resolve, 50))
        }
        throw new OverleafError(
          'Overleaf took the change but did not confirm it in time. Read the file to check whether it arrived.'
        )
      }

      // Not confirmed in time. Still waiting in the queue means document-updater
      // does not read it: take it back, nothing has changed.
      if ((await redis.lRem(queueKey, 1, update)) > 0) {
        const notProcessed = new EditNotProcessedError('document-updater did not take the operation')
        notProcessed.permanent = !errorMessage
        throw notProcessed
      }
      // Taken from the queue: look for it among the document's recent ops
      if (await this._opWasApplied(projectId, docId, version, source)) return
      if (errorMessage) throw rejected(errorMessage)
      throw new OverleafError(
        'Overleaf took the change but did not confirm it in time. Read the file to check whether it arrived.'
      )
    } finally {
      clearTimeout(timer)
      subscriber.destroy?.()
    }
  }

  async _opWasApplied(projectId, docId, version, source) {
    try {
      const doc = await this.getDoc(projectId, docId, { fromVersion: version })
      return (doc.ops || []).some(op => op.meta?.source === source)
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------------
  // Web private API
  // ---------------------------------------------------------------------

  _webAuth() {
    const { webApiUser, webApiPassword } = this.config
    return (
      'Basic ' + Buffer.from(`${webApiUser}:${webApiPassword}`).toString('base64')
    )
  }

  _updateUrl(projectId, path) {
    const encoded = normalisePath(path)
      .split('/')
      .map(encodeURIComponent)
      .join('/')
    return `${this.config.webUrl}/project/${projectId}/user/${this.userId}/update/${encoded}`
  }

  /**
   * Create or replace a file (doc or binary) at a path, creating folders.
   * Uses the same endpoint as Overleaf's Dropbox sync: web checks that the
   * user has write access and records the change as theirs.
   */
  async putContents(projectId, path, body) {
    this.assertKeyMayChange(projectId)
    const res = await fetch(this._updateUrl(projectId, path), {
      method: 'POST',
      headers: {
        Authorization: this._webAuth(),
        'Content-Type': 'application/octet-stream',
        'X-Update-Source': this.config.updateSource,
      },
      body,
    })
    await checkResponse(res, `Writing ${path}`)
    const result = await res.json()
    if (result.status === 'rejected') {
      throw new OverleafError(
        `Overleaf rejected ${path}: the file name may be one Overleaf ignores ` +
          '(e.g. .aux, .log, .bbl, hidden files), or the project is archived or trashed'
      )
    }
    return result
  }

  async deleteContents(projectId, path) {
    this.assertKeyMayChange(projectId)
    const res = await fetch(this._updateUrl(projectId, path), {
      method: 'DELETE',
      headers: {
        Authorization: this._webAuth(),
        'X-Update-Source': this.config.updateSource,
      },
    })
    await checkResponse(res, `Deleting ${path}`)
  }

  async createProject(name) {
    this.assertKeyMayCreate()
    const res = await fetch(
      `${this.config.webUrl}/user/${this.userId}/project/new`,
      {
        method: 'POST',
        headers: {
          Authorization: this._webAuth(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ projectName: name }),
      }
    )
    await checkResponse(res, 'Creating project')
    const { projectId } = await res.json()
    return projectId
  }

  /** Returns a fetch Response with the project as ZIP. */
  async fetchProjectZip(projectId) {
    const res = await fetch(
      `${this.config.webUrl}/internal/project/${projectId}/zip`,
      { headers: { Authorization: this._webAuth() } }
    )
    return await checkResponse(res, 'Downloading project')
  }

  // ---------------------------------------------------------------------
  // Binary files (filestore)
  // ---------------------------------------------------------------------

  async blobUrl(project, hash) {
    const historyId = project.overleaf?.history?.id
    const key = `${historyId}:${hash}`
    if (this.blobUrlCache.has(key)) return this.blobUrlCache.get(key)
    const base = this.config.filestoreUrl
    const candidates = [
      `${base}/history/project/${historyId}/hash/${hash}`,
      `${base}/history/global/hash/${hash}`,
    ]
    for (const url of candidates) {
      const res = await fetch(url, { method: 'HEAD' })
      if (res.ok) {
        this.blobUrlCache.set(key, url)
        return url
      }
    }
    throw new OverleafError(`File content not found (hash ${hash})`)
  }

  async getFileBuffer(project, entry) {
    const url = await this.blobUrl(project, entry.hash)
    const res = await fetch(url)
    await checkResponse(res, `Reading ${entry.path}`)
    return Buffer.from(await res.arrayBuffer())
  }

  // ---------------------------------------------------------------------
  // Compiling (CLSI)
  // ---------------------------------------------------------------------

  /**
   * POST to the CLSI for a project. The CLSI runs one compile (or word
   * count) per project folder at a time and answers 423 to a second one, and
   * 503 when it already runs as many as it may. So requests from this
   * server for the same project wait for each other, and a 423 or 503 from
   * elsewhere (a second container) is tried again for a while.
   */
  async _clsiPost(projectId, path, body, { what, timeoutMs }) {
    const queues = this.shared.clsiQueues
    const previous = queues.get(projectId) || Promise.resolve()
    const run = previous.catch(() => {}).then(() => this._clsiPostRetrying(path, body, { what, timeoutMs }))
    const tail = run.catch(() => {})
    queues.set(projectId, tail)
    tail.then(() => {
      if (queues.get(projectId) === tail) queues.delete(projectId)
    })
    return run
  }

  async _clsiPostRetrying(path, body, { what, timeoutMs }) {
    const delays = this.config.clsiBusyRetryMs ?? CLSI_BUSY_RETRY_MS
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${this.config.clsiUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.status !== 423 && res.status !== 503) return await checkResponse(res, what)
      await res.body?.cancel()
      if (attempt >= delays.length) {
        throw new OverleafError(
          res.status === 423
            ? `${what} failed: another compile of this project is still running. Try again in a minute.`
            : `${what} failed: the compile service is busy with other projects. Try again in a minute.`
        )
      }
      await new Promise(resolve => setTimeout(resolve, delays[attempt]))
    }
  }

  /** The compile request for the CLSI with the project's current content. */
  async buildCompileRequest(project, { rootPath, compiler, draft = false } = {}) {
    const projectId = project._id.toString()
    const entries = this.tree(project)
    const rootResourcePath = rootPath ? normalisePath(rootPath) : this.rootDocPath(project)
    if (!rootResourcePath) {
      throw new OverleafError(
        'No main file: set the main document in Overleaf or pass root_file'
      )
    }
    if (!entries.some(e => e.type === 'doc' && e.path === rootResourcePath)) {
      throw new OverleafError(`Main file not found: ${rootResourcePath}`)
    }

    const options = this.compileOptions(project, { compiler, draft })

    // One after another on purpose: document-updater answers requests for
    // several docs of a project at once far more slowly (measured with
    // Overleaf 6.3.4: 41 docs in 0.1 s one by one, 2.5 to 4.5 s eight at a time)
    const resources = []
    for (const entry of entries) {
      if (entry.type === 'doc') {
        resources.push({ path: entry.path, content: await this.getDocText(projectId, entry.id) })
      } else if (entry.type === 'file') {
        resources.push({
          path: entry.path,
          url: await this.blobUrl(project, entry.hash),
          modified: entry.created ? new Date(entry.created).getTime() : undefined,
        })
      }
    }

    const request = { compile: { options, rootResourcePath, resources } }
    return { request, rootResourcePath, usedCompiler: options.compiler }
  }

  /** The options of a compile request: the project's compiler and TeX Live image. */
  compileOptions(project, { compiler, draft = false } = {}) {
    const usedCompiler = compiler || project.compiler || 'pdflatex'
    if (!VALID_COMPILERS.includes(usedCompiler)) {
      throw new OverleafError(`Unknown compiler: ${usedCompiler}`)
    }
    return {
      compiler: usedCompiler,
      timeout: this.config.compileTimeoutSeconds,
      imageName: project.imageName || undefined,
      draft: Boolean(draft),
      syncType: 'full',
      flags: ['-file-line-error'],
    }
  }

  async compile(project, options = {}) {
    const projectId = project._id.toString()
    const { request, rootResourcePath, usedCompiler } = await this.buildCompileRequest(project, options)
    const result = await this.sendCompile(projectId, request)
    return { ...result, compiler: usedCompiler, rootResourcePath }
  }

  /**
   * Send a compile request to the CLSI: { status, error, outputFiles, logText }.
   * With dir, the CLSI compiles in a folder of its own for the project
   * (its "user" folder), so the output of the normal compile stays as it is.
   */
  async sendCompile(projectId, request, { dir } = {}) {
    if (dir !== undefined && !/^[0-9a-f]{24}$/.test(dir)) throw new Error(`Invalid compile folder: ${dir}`)
    const path = dir ? `/project/${projectId}/user/${dir}/compile` : `/project/${projectId}/compile`
    const res = await this._clsiPost(dir ? `${projectId}-${dir}` : projectId, path, request, {
      what: 'Compiling',
      timeoutMs: (this.config.compileTimeoutSeconds + 60) * 1000,
    })
    const { compile } = await res.json()

    const outputFiles = (compile.outputFiles || []).map(file => ({
      path: file.path,
      type: file.type,
      build: file.build,
      // Path on the CLSI output server (the URL's host is not reachable)
      urlPath: new URL(file.url, 'http://clsi').pathname,
    }))
    const log = outputFiles.find(f => f.path === 'output.log')
    const logText = log ? await this.fetchOutput(log.urlPath, 'text') : ''

    return {
      status: compile.status,
      error: compile.error || null,
      outputFiles,
      logText,
    }
  }

  /**
   * Count words with texcount, as Overleaf's word count does, on the
   * current content (sent along like a compile, without compiling).
   */
  async wordCount(project, file) {
    const projectId = project._id.toString()
    const { request, rootResourcePath } = await this.buildCompileRequest(project, { rootPath: file })
    const url = new URL(`/project/${projectId}/wordcount`, 'http://clsi')
    url.searchParams.set('file', rootResourcePath)
    if (project.imageName) url.searchParams.set('image', project.imageName)
    const res = await this._clsiPost(projectId, url.pathname + url.search, request, {
      what: 'Counting words',
      timeoutMs: 120 * 1000,
    })
    const { texcount } = await res.json()
    return { file: rootResourcePath, ...texcount }
  }

  // ---------------------------------------------------------------------
  // History (project-history service)
  // ---------------------------------------------------------------------

  _historyUrl(projectId, path = '') {
    return `${this.config.projectHistoryUrl}/project/${projectId}${path}`
  }

  /** Process queued changes so the history includes the latest edits. */
  async flushHistory(projectId) {
    const res = await fetch(this._historyUrl(projectId, '/flush'), { method: 'POST' })
    await checkResponse(res, 'Updating the history')
  }

  /** Groups of changes, newest first: { updates, nextBeforeTimestamp }. */
  async getHistoryUpdates(projectId, { before, minCount = 20 } = {}) {
    const url = new URL(this._historyUrl(projectId, '/updates'))
    url.searchParams.set('min_count', String(minCount))
    if (before) url.searchParams.set('before', String(before))
    const res = await fetch(url)
    await checkResponse(res, 'Reading the history')
    return await res.json()
  }

  async getHistoryLabels(projectId) {
    const res = await fetch(this._historyUrl(projectId, '/labels'))
    await checkResponse(res, 'Reading the labels')
    return await res.json()
  }

  async getCurrentVersion(projectId) {
    const res = await fetch(this._historyUrl(projectId, '/version'))
    await checkResponse(res, 'Reading the version')
    return (await res.json()).version
  }

  /** Name a version, like "Label this version" in Overleaf's history. */
  async createLabel(projectId, version, comment) {
    this.assertKeyMayChange(projectId)
    const res = await fetch(this._historyUrl(projectId, '/labels'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version,
        comment,
        user_id: this.userId.toString(),
        created_at: new Date().toISOString(),
        validate_exists: true,
      }),
    })
    if (res.status === 404) throw new OverleafError(`Version ${version} does not exist`)
    await checkResponse(res, 'Creating the label')
    return await res.json()
  }

  /**
   * A file as it was at a version: { type: 'text', content },
   * { type: 'binary', buffer } or null if it did not exist then.
   */
  async getFileAtVersion(project, version, path) {
    const projectId = project._id.toString()
    const res = await fetch(this._historyUrl(projectId, `/version/${version}`))
    if (res.status === 404) throw new OverleafError(`Version ${version} does not exist`)
    await checkResponse(res, 'Reading the version')
    const snapshot = await res.json()
    const file = snapshot.files?.[normalisePath(path)]
    if (!file) return null
    if (typeof file.data?.content === 'string') return { type: 'text', content: file.data.content }
    if (file.data?.hash) {
      const historyId = project.overleaf?.history?.id ?? projectId
      const blob = await fetch(`${this.config.projectHistoryUrl}/project/${historyId}/blob/${file.data.hash}`)
      await checkResponse(blob, `Reading ${path} at version ${version}`)
      const buffer = Buffer.from(await blob.arrayBuffer())
      return { type: 'binary', buffer }
    }
    return null
  }

  /**
   * All files of the project as they were at a version:
   * [{ path, content }] for text kept inline, [{ path, hash }] otherwise
   * (binary files and large text, read with getHistoryBlob).
   */
  async getSnapshot(project, version) {
    const projectId = project._id.toString()
    const res = await fetch(this._historyUrl(projectId, `/version/${version}`))
    if (res.status === 404) throw new OverleafError(`Version ${version} does not exist`)
    await checkResponse(res, 'Reading the version')
    const snapshot = await res.json()
    return Object.entries(snapshot.files || {}).flatMap(([path, file]) => {
      if (typeof file.data?.content === 'string') return [{ path, content: file.data.content }]
      if (file.data?.hash) return [{ path, hash: file.data.hash }]
      return []
    })
  }

  /** A blob from the project history (a file at an earlier version), as a Buffer. */
  async getHistoryBlob(project, hash, what = 'a file') {
    const historyId = project.overleaf?.history?.id ?? project._id.toString()
    const res = await fetch(`${this.config.projectHistoryUrl}/project/${historyId}/blob/${hash}`)
    await checkResponse(res, `Reading ${what}`)
    return Buffer.from(await res.arrayBuffer())
  }

  /** Paths that existed at a version. */
  async getPathsAtVersion(projectId, version) {
    const res = await fetch(this._historyUrl(projectId, `/paths/version/${version}`))
    if (res.status === 404) throw new OverleafError(`Version ${version} does not exist`)
    await checkResponse(res, 'Reading the version')
    return (await res.json()).paths
  }

  // ---------------------------------------------------------------------
  // Projects: rename, file moves
  // ---------------------------------------------------------------------

  /** Rename a project as ProjectDetailsHandler.renameProject does. */
  async renameProject(project, newName) {
    this.assertKeyMayChange(project._id)
    const name = String(newName).replace(/[\u0000-\u001f\u007f]/g, '').trim()
    if (!name) throw new OverleafError('The project name cannot be blank')
    if (name.length > 150) throw new OverleafError('The project name is too long (at most 150 characters)')
    if (/[\\/]/.test(name)) throw new OverleafError('The project name cannot contain / or \\')
    await this.db
      .collection('projects')
      .updateOne({ _id: project._id }, { $set: { name, lastUpdated: new Date(), lastUpdatedBy: toObjectId(this.userId) } })
    await this.publishEditorEvent(project._id.toString(), 'projectNameUpdated', name)
    return name
  }

  /** Copy compiler, TeX Live image and spell check language to another project. */
  async copyProjectSettings(project, targetId) {
    const set = {}
    for (const key of ['compiler', 'imageName', 'spellCheckLanguage']) {
      if (project[key]) set[key] = project[key]
    }
    if (Object.keys(set).length) {
      await this.db.collection('projects').updateOne({ _id: toObjectId(targetId) }, { $set: set })
    }
  }

  /** Content of a doc or file entry, for copying. */
  async readEntry(project, entry) {
    if (entry.type === 'doc') {
      return Buffer.from(await this.getDocText(project._id.toString(), entry.id), 'utf8')
    }
    return this.getFileBuffer(project, entry)
  }

  async fetchOutput(urlPath, as = 'response') {
    const res = await fetch(`${this.config.clsiOutputUrl}${urlPath}`)
    await checkResponse(res, `Fetching ${urlPath}`)
    if (as === 'text') return await res.text()
    return res
  }
}
