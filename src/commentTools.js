// Comments of the review panel: read, add, reply, resolve.
//
// A comment is a chat thread (the messages) plus a range in a document (the
// commented text), as in Overleaf's editor. They are only visible with track
// changes (Server Pro, or a Community Edition with the track-changes module).

import { z } from 'zod'
import { OverleafError } from './overleaf.js'
import { handle, pathArg, projectArg, text } from './tools.js'

const COMMENT_LEVELS = new Set(['owner', 'readAndWrite', 'review'])
const MAX_QUOTE_SHOWN = 300

const threadArg = z.string().regex(/^[0-9a-f]{24}$/).describe('Id of the comment thread, from list_comments')

function authorName(user) {
  if (!user) return 'deleted user'
  return [user.first_name, user.last_name].filter(Boolean).join(' ') || user.email
}

function lineOf(textBefore) {
  return textBefore.split('\n').length
}

function shorten(value) {
  return value.length > MAX_QUOTE_SHOWN ? `${value.slice(0, MAX_QUOTE_SHOWN)}…` : value
}

/**
 * Where text to comment on starts: quote must occur exactly once, or once
 * starting on the given line (1-based).
 */
export function findQuote(content, quote, line) {
  const starts = []
  for (let at = content.indexOf(quote); at !== -1; at = content.indexOf(quote, at + 1)) starts.push(at)
  const candidates = line ? starts.filter(at => lineOf(content.slice(0, at)) === line) : starts
  if (candidates.length === 1) return candidates[0]
  const where = line ? ` starting on line ${line}` : ''
  if (!candidates.length) {
    throw new OverleafError(
      `The quote does not occur${where}${starts.length ? ` (it occurs ${starts.length} times elsewhere)` : ''}. ` +
        'Quote the text exactly as read_file shows it. Nothing was added.'
    )
  }
  throw new OverleafError(
    `The quote occurs ${candidates.length} times${where}. Quote more of the text${line ? '' : ', or give line'}. Nothing was added.`
  )
}

/** Comment ranges of the project's documents: threadId → { docId, path, line, quote }. */
async function commentPlaces(overleaf, project, onlyPath) {
  const projectId = project._id.toString()
  const places = new Map()
  for (const entry of overleaf.tree(project)) {
    if (entry.type !== 'doc' || (onlyPath && entry.path !== onlyPath)) continue
    const doc = await overleaf.getDoc(projectId, entry.id)
    const content = doc.lines.join('\n')
    for (const comment of doc.ranges?.comments ?? []) {
      const { p, c, t } = comment.op
      places.set(String(t ?? comment.id), { docId: entry.id, path: entry.path, line: lineOf(content.slice(0, p)), quote: c })
    }
  }
  return places
}

/** The project and a check that the user may write comments in it. */
async function projectForComments(overleaf, ref) {
  if (!overleaf.config.trackChanges) {
    throw new OverleafError(
      'Comments are not set up on this server (TRACK_CHANGES): the review panel that shows them is missing. Nothing was changed.'
    )
  }
  const project = await overleaf.getProject(ref)
  overleaf.assertKeyMayChange(project._id)
  return project
}

async function findThread(overleaf, project, threadId) {
  const place = (await commentPlaces(overleaf, project)).get(threadId)
  if (!place) throw new OverleafError(`No comment ${threadId} in "${project.name}". list_comments shows the comments.`)
  return place
}

export function registerCommentTools(server, overleaf) {
  server.registerTool(
    'list_comments',
    {
      title: 'List comments',
      description:
        'The comments of the review panel in Overleaf: for each, the file, line and commented text, the messages with ' +
        'author and time, and whether it is resolved. Open comments only, unless include_resolved.',
      inputSchema: {
        project: projectArg,
        path: pathArg.optional().describe('Only comments in this file'),
        include_resolved: z.boolean().optional().describe('Also list resolved comments'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, path, include_resolved = false }) => {
      const project = await overleaf.getProject(ref)
      if (!overleaf.canChat(project)) {
        throw new OverleafError('You cannot see the comments of this project (joined with a read-only link)')
      }
      if (path && !overleaf.findEntry(project, path)) throw new OverleafError(`File not found: ${path}`)
      const onlyPath = path ? overleaf.findEntry(project, path).path : null
      const [places, threads] = await Promise.all([
        commentPlaces(overleaf, project, onlyPath),
        overleaf.getThreads(project._id.toString()),
      ])
      const shown = [...places].filter(([id]) => threads[id] && (include_resolved || !threads[id].resolved))
      const users = await overleaf.getUsersById(
        shown.flatMap(([id]) => [...threads[id].messages.map(m => m.user_id), threads[id].resolved_by_user_id])
      )
      const comments = shown
        .sort(([, a], [, b]) => a.path.localeCompare(b.path) || a.line - b.line)
        .map(([id, place]) => {
          const thread = threads[id]
          return {
            id,
            file: place.path,
            line: place.line,
            text: shorten(place.quote),
            resolved: thread.resolved ? `by ${authorName(users.get(String(thread.resolved_by_user_id)))}` : undefined,
            messages: thread.messages.map(m => ({
              author: authorName(users.get(String(m.user_id))),
              at: new Date(m.timestamp).toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
              content: m.content,
            })),
          }
        })
      if (!comments.length) {
        return text(`No ${include_resolved ? '' : 'open '}comments in "${project.name}"${onlyPath ? ` (${onlyPath})` : ''}.`)
      }
      return text(comments)
    })
  )

  server.registerTool(
    'add_comment',
    {
      title: 'Add comment',
      description:
        'Attach a comment to text in a document, as in the review panel in Overleaf; the text itself does not change. ' +
        'quote is the commented text, exactly as read_file shows it; it must occur once, or once starting on line. ' +
        'Keep the quote short (a phrase or sentence). The comment appears under the name of the account this server works ' +
        'for, so say in it that an AI assistant wrote it. People who have the project open see it right away.',
      inputSchema: {
        project: projectArg,
        path: pathArg,
        quote: z.string().min(1).max(5000),
        content: z.string().min(1).max(10000).describe('The comment, plain text'),
        line: z.number().int().min(1).optional().describe('Line on which the quote starts, when it occurs more than once'),
      },
    },
    handle(async ({ project: ref, path, quote, content, line }) => {
      const project = await projectForComments(overleaf, ref)
      if (!COMMENT_LEVELS.has(project._access)) {
        throw new OverleafError(`You have ${project._access} access to "${project.name}" and cannot comment on it`)
      }
      const entry = overleaf.findEntry(project, path)
      if (!entry) throw new OverleafError(`File not found: ${path}`)
      if (entry.type !== 'doc') throw new OverleafError(`${path} is not a text document`)
      const projectId = project._id.toString()
      const content0 = await overleaf.getDocText(projectId, entry.id)
      const position = findQuote(content0, quote, line)
      const id = await overleaf.addComment(projectId, entry.id, { position, quote, content })
      return text(`Comment ${id} added to ${entry.path}, line ${lineOf(content0.slice(0, position))}.`)
    })
  )

  server.registerTool(
    'reply_to_comment',
    {
      title: 'Reply to comment',
      description:
        'Answer a comment of the review panel in Overleaf. The reply appears under the name of the account this server ' +
        'works for, so say in it that an AI assistant wrote it.',
      inputSchema: {
        project: projectArg,
        thread_id: threadArg,
        content: z.string().min(1).max(10000).describe('The reply, plain text'),
      },
    },
    handle(async ({ project: ref, thread_id, content }) => {
      const project = await projectForComments(overleaf, ref)
      if (!overleaf.canChat(project)) {
        throw new OverleafError('You cannot answer comments in this project (joined with a read-only link)')
      }
      const place = await findThread(overleaf, project, thread_id)
      const { live } = await overleaf.sendCommentMessage(project._id.toString(), thread_id, content)
      return text(
        `Replied to the comment in ${place.path}, line ${place.line}.` +
          (live ? '' : ' Open editors could not be notified; people see it after reloading.')
      )
    })
  )

  server.registerTool(
    'resolve_comment',
    {
      title: 'Resolve comment',
      description:
        'Mark a comment of the review panel in Overleaf as resolved (done), or with reopen open it again. ' +
        'Resolved comments stay in the review panel under "Resolved comments".',
      inputSchema: {
        project: projectArg,
        thread_id: threadArg,
        reopen: z.boolean().optional().describe('Open a resolved comment again'),
      },
    },
    handle(async ({ project: ref, thread_id, reopen = false }) => {
      const project = await projectForComments(overleaf, ref)
      const projectId = project._id.toString()
      const place = await findThread(overleaf, project, thread_id)
      const thread = (await overleaf.getThreads(projectId))[thread_id]
      if (!thread) throw new OverleafError(`No comment ${thread_id} in "${project.name}"`)
      // Like Overleaf: owners and editors always, reviewers only for comments they started
      const mayResolve =
        ['owner', 'readAndWrite'].includes(project._access) ||
        (project._access === 'review' && String(thread.messages[0]?.user_id) === overleaf.userId.toString())
      if (!mayResolve) {
        throw new OverleafError(`You have ${project._access} access to "${project.name}" and cannot resolve this comment`)
      }
      if (Boolean(thread.resolved) === !reopen) {
        return text(`The comment in ${place.path}, line ${place.line} is already ${reopen ? 'open' : 'resolved'}.`)
      }
      await overleaf.setThreadResolved(projectId, place.docId, thread_id, !reopen)
      return text(`${reopen ? 'Reopened' : 'Resolved'} the comment in ${place.path}, line ${place.line}.`)
    })
  )
}
