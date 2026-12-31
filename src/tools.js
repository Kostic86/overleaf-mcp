// MCP tool definitions.

import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { OverleafError, normalisePath } from './overleaf.js'
import { summariseLog } from './latexlog.js'
import { copyProject } from './copyProject.js'
import { replacementOp } from './textops.js'
import { MAX_PAGES_PER_CALL, PageSpecError, closePdf, openPdf, parsePages, renderPage } from './pdfrender.js'

const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}
const MAX_INLINE_IMAGE_BYTES = 1024 * 1024
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
const LINK_LIFETIME_SECONDS = 60 * 60
const UPLOAD_LINK_LIFETIME_SECONDS = 15 * 60
export { MAX_UPLOAD_BYTES }

export function text(value) {
  return {
    content: [
      {
        type: 'text',
        text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
      },
    ],
  }
}

function errorResult(err) {
  const message =
    err instanceof OverleafError || err instanceof z.ZodError
      ? err.message
      : `Internal error: ${err.message}`
  return { content: [{ type: 'text', text: message }], isError: true }
}

/** Wrap a handler so errors become MCP error results. */
export function handle(fn) {
  return async args => {
    try {
      return await fn(args)
    } catch (err) {
      if (!(err instanceof OverleafError)) console.error(err)
      return errorResult(err)
    }
  }
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0
  let count = 0
  let index = haystack.indexOf(needle)
  while (index !== -1) {
    count++
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}

// -----------------------------------------------------------------------
// Signed download links
// -----------------------------------------------------------------------

// The link names the user it was made for; the download runs with that
// user's access, so a link never reaches more than its user could.
function sign(secret, projectId, kind, expires, userId) {
  return createHmac('sha256', secret)
    .update(`${projectId}:${kind}:${expires}:${userId}`)
    .digest('hex')
}

export function makeDownloadLink(config, projectId, kind, userId) {
  if (!config.publicUrl) return null
  const expires = Math.floor(Date.now() / 1000) + LINK_LIFETIME_SECONDS
  const sig = sign(config.token, projectId, kind, expires, userId)
  const file = { pdf: 'output.pdf', zip: 'project.zip', diff: 'changes.pdf' }[kind]
  return `${config.publicUrl}/mcp/download/${projectId}/${file}?user=${userId}&expires=${expires}&sig=${sig}`
}

/** A signed link to /mcp/download/<project>/<file> with more query parameters, all part of kind. */
export function makeSignedLink(config, projectId, kind, userId, file, params = {}) {
  if (!config.publicUrl) return null
  const expires = Math.floor(Date.now() / 1000) + LINK_LIFETIME_SECONDS
  const sig = sign(config.token, projectId, kind, expires, userId)
  const q = new URLSearchParams({ ...params, user: String(userId), expires: String(expires), sig })
  return `${config.publicUrl}/mcp/download/${projectId}/${file}?${q}`
}

export function verifyDownloadLink(config, projectId, kind, { user, expires, sig }) {
  if (!/^[0-9a-f]{24}$/.test(String(user))) return false
  if (!/^\d+$/.test(String(expires)) || Number(expires) < Date.now() / 1000) {
    return false
  }
  const expected = Buffer.from(sign(config.token, projectId, kind, expires, user))
  const given = Buffer.from(String(sig || ''))
  return expected.length === given.length && timingSafeEqual(expected, given)
}

// Upload links: the path is part of the signature, so a link writes only
// that one file. Checked again on use with the user's rights.
export function makeUploadLink(config, projectId, path, userId) {
  if (!config.publicUrl) return null
  const expires = Math.floor(Date.now() / 1000) + UPLOAD_LINK_LIFETIME_SECONDS
  const sig = sign(config.token, projectId, `upload:${path}`, expires, userId)
  const q = new URLSearchParams({ path, user: String(userId), expires: String(expires), sig })
  return `${config.publicUrl}/mcp/upload/${projectId}?${q}`
}

export function verifyUploadLink(config, projectId, { path, ...rest }) {
  return typeof path === 'string' && path !== '' && verifyDownloadLink(config, projectId, `upload:${path}`, rest)
}

/** Compile and remember the result for get_compile_log, view_pdf and links. */
async function compileAndRemember(overleaf, compiles, project, options) {
  const result = await overleaf.compile(project, options)
  const pdf = result.outputFiles.find(f => f.path === 'output.pdf')
  const last = await compiles.set(project._id.toString(), {
    at: new Date().toISOString(),
    status: result.status,
    logText: result.logText,
    pdfUrlPath: pdf?.urlPath || null,
  })
  return { result, pdf, last }
}

/**
 * The PDF of the last compile through this server as a fetch Response,
 * compiling first when asked to, when there is none yet, or when the
 * compile service has already removed the output (for example after a
 * restart of Overleaf). Also used by the download links.
 */
export async function fetchLastPdf(overleaf, compiles, project, { compileFirst = false } = {}) {
  const projectId = project._id.toString()
  let compiled = false
  let last = compileFirst ? null : await compiles.get(projectId)
  if (!last?.pdfUrlPath) {
    ;({ last } = await compileAndRemember(overleaf, compiles, project, {}))
    compiled = true
  }
  const fetchPdf = async () => {
    if (!last?.pdfUrlPath) {
      throw new OverleafError(
        `The compile produced no PDF (status ${last?.status}). Run compile to see the errors.`
      )
    }
    return overleaf.fetchOutput(last.pdfUrlPath)
  }
  try {
    return { response: await fetchPdf(), compiled, last }
  } catch (err) {
    if (compiled || (err instanceof OverleafError && /produced no PDF/.test(err.message))) throw err
    ;({ last } = await compileAndRemember(overleaf, compiles, project, {}))
    return { response: await fetchPdf(), compiled: true, last }
  }
}

// -----------------------------------------------------------------------
// Tools
// -----------------------------------------------------------------------

export const projectArg = z
  .string()
  .describe('Project id (24 hex characters) or exact project name')
export const pathArg = z
  .string()
  .describe('File path inside the project, e.g. "main.tex" or "sections/intro.tex"')
const trackChangesArg = z
  .boolean()
  .optional()
  .describe(
    'true: record the change as a suggestion (track changes) that people accept or reject in the review panel; ' +
      'false: edit directly. Default: the mode the user has set for the project in the editor (Editing or Reviewing)'
  )

function trackedNote(tracked) {
  return tracked ? ' as tracked changes, to be accepted or rejected in the review panel in Overleaf' : ''
}

export function registerTools(server, overleaf, config, compiles, templates) {
  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description:
        'List the Overleaf projects you can access, most recently changed first.',
      inputSchema: {
        query: z.string().optional().describe('Only projects whose name contains this text'),
        include_archived: z
          .boolean()
          .optional()
          .describe('Also list archived and trashed projects'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ query, include_archived }) => {
      const projects = await overleaf.listProjects({
        query,
        includeArchived: include_archived,
      })
      return text(projects)
    })
  )

  server.registerTool(
    'list_files',
    {
      title: 'List files',
      description:
        'List the folders, documents (editable text) and binary files of a project, and its main document.',
      inputSchema: { project: projectArg },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref }) => {
      const project = await overleaf.getProject(ref)
      return text({
        id: project._id.toString(),
        name: project.name,
        access: project._access,
        compiler: project.compiler || 'pdflatex',
        mainDocument: overleaf.rootDocPath(project),
        entries: overleaf.tree(project).map(({ type, path }) => ({ type, path })),
      })
    })
  )

  server.registerTool(
    'read_file',
    {
      title: 'Read file',
      description:
        'Read a document as text, including unsaved changes from people editing it right now. ' +
        'Images up to 1 MB are returned as images; other binary files only as metadata.',
      inputSchema: {
        project: projectArg,
        path: pathArg,
        start_line: z.number().int().min(1).optional().describe('First line to return (1-based)'),
        end_line: z.number().int().min(1).optional().describe('Last line to return'),
        line_numbers: z.boolean().optional().describe('Prefix each line with its number'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, path, start_line, end_line, line_numbers }) => {
      const project = await overleaf.getProject(ref)
      const entry = overleaf.findEntry(project, path)
      if (!entry) throw new OverleafError(`File not found: ${path}`)
      if (entry.type === 'folder') throw new OverleafError(`${path} is a folder`)

      if (entry.type === 'file') {
        const extension = entry.path.split('.').pop().toLowerCase()
        const buffer = await overleaf.getFileBuffer(project, entry)
        if (IMAGE_TYPES[extension] && buffer.length <= MAX_INLINE_IMAGE_BYTES) {
          return {
            content: [
              { type: 'text', text: `${entry.path} (${buffer.length} bytes)` },
              {
                type: 'image',
                data: buffer.toString('base64'),
                mimeType: IMAGE_TYPES[extension],
              },
            ],
          }
        }
        return text({ path: entry.path, type: 'binary file', bytes: buffer.length })
      }

      const content = await overleaf.getDocText(project._id.toString(), entry.id)
      const lines = content.split('\n')
      const start = start_line ? start_line - 1 : 0
      const end = end_line ? Math.min(end_line, lines.length) : lines.length
      const selected = lines.slice(start, end)
      const body = line_numbers
        ? selected.map((line, i) => `${String(start + i + 1).padStart(5)}  ${line}`).join('\n')
        : selected.join('\n')
      const range =
        start_line || end_line ? ` lines ${start + 1}–${end} of ${lines.length}` : ` (${lines.length} lines)`
      return text(`${entry.path}${range}\n\n${body}`)
    })
  )

  server.registerTool(
    'search_project',
    {
      title: 'Search project',
      description: 'Search all documents of a project for a text or regular expression.',
      inputSchema: {
        project: projectArg,
        pattern: z.string().min(1),
        regex: z.boolean().optional().describe('Treat pattern as a JavaScript regular expression'),
        case_sensitive: z.boolean().optional(),
        max_results: z.number().int().min(1).max(1000).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, pattern, regex, case_sensitive, max_results = 200 }) => {
      const project = await overleaf.getProject(ref)
      const flags = case_sensitive ? '' : 'i'
      const matcher = regex
        ? new RegExp(pattern, flags)
        : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags)
      const results = []
      for (const entry of overleaf.tree(project)) {
        if (entry.type !== 'doc') continue
        const content = await overleaf.getDocText(project._id.toString(), entry.id)
        content.split('\n').forEach((line, i) => {
          if (results.length < max_results && matcher.test(line)) {
            results.push(`${entry.path}:${i + 1}: ${line}`)
          }
        })
        if (results.length >= max_results) break
      }
      return text(results.length ? results.join('\n') : 'No matches')
    })
  )

  server.registerTool(
    'write_file',
    {
      title: 'Write file',
      description:
        'Create a text file or replace its whole content. Missing folders are created. ' +
        'Changes to an existing document reach open editors live, like a collaborator typing. ' +
        'For small changes prefer edit_file.',
      inputSchema: {
        project: projectArg,
        path: pathArg,
        content: z.string().describe('The complete new content'),
        track_changes: trackChangesArg,
      },
      annotations: { destructiveHint: true },
    },
    handle(async ({ project: ref, path, content, track_changes }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const projectId = project._id.toString()
      const entry = overleaf.findEntry(project, path)
      if (entry?.type === 'folder') throw new OverleafError(`${path} is a folder`)
      if (entry?.type === 'doc') {
        const tracked = await overleaf.replaceDocText(project, entry.id, content, track_changes)
        return text(`Updated ${entry.path} (${content.split('\n').length} lines)${trackedNote(tracked)}`)
      }
      if (track_changes) {
        throw new OverleafError(`${path} is not an existing text document; only changes to one can be tracked. Nothing was changed.`)
      }
      await overleaf.putContents(projectId, path, Buffer.from(content, 'utf8'))
      return text(`${entry ? 'Replaced' : 'Created'} ${normalisePath(path)}`)
    })
  )

  server.registerTool(
    'edit_file',
    {
      title: 'Edit file',
      description:
        'Replace text in a document. Each old_text must occur exactly once at the moment it is applied; ' +
        'include enough surrounding text to make it unique. Edits are applied in order and saved together. ' +
        'Open editors update live. Set track_changes when the user wants to review the changes.',
      inputSchema: {
        project: projectArg,
        path: pathArg,
        edits: z
          .array(
            z.object({
              old_text: z.string().min(1),
              new_text: z.string(),
            })
          )
          .min(1),
        track_changes: trackChangesArg,
      },
      annotations: { destructiveHint: true },
    },
    handle(async ({ project: ref, path, edits, track_changes }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const projectId = project._id.toString()
      const entry = overleaf.findEntry(project, path)
      if (!entry) throw new OverleafError(`File not found: ${path}`)
      if (entry.type !== 'doc') throw new OverleafError(`${path} is not a text document`)
      const trackChanges = overleaf.wantsTrackChanges(project, track_changes)

      const doc = await overleaf.getDoc(projectId, entry.id)
      let content = doc.lines.join('\n')
      // The operation is built from the replacements themselves: their
      // places are known, so the whole document need not be compared
      const op = []
      edits.forEach(({ old_text, new_text }, i) => {
        const count = countOccurrences(content, old_text)
        if (count !== 1) {
          throw new OverleafError(
            `Edit ${i + 1}: old_text occurs ${count} times, it must occur exactly once. Nothing was changed.`
          )
        }
        const at = content.indexOf(old_text)
        op.push(...replacementOp(at, old_text, new_text))
        content = content.slice(0, at) + new_text + content.slice(at + old_text.length)
      })
      // Sent as an operation on the version read above, so text others
      // type meanwhile is merged in, not overwritten
      await overleaf.changeDocText(projectId, entry.id, doc, content, op, { trackChanges })
      return text(`Applied ${edits.length} edit(s) to ${entry.path}${trackedNote(trackChanges)}`)
    })
  )

  server.registerTool(
    'upload_file',
    {
      title: 'Upload file',
      description:
        'Create or replace a binary file such as an image or PDF figure, given as base64. Missing folders are created.',
      inputSchema: {
        project: projectArg,
        path: pathArg,
        content_base64: z.string().min(1),
      },
      annotations: { destructiveHint: true },
    },
    handle(async ({ project: ref, path, content_base64 }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const buffer = Buffer.from(content_base64, 'base64')
      if (buffer.length > MAX_UPLOAD_BYTES) {
        throw new OverleafError('File is larger than 50 MB')
      }
      await overleaf.putContents(project._id.toString(), path, buffer)
      return text(`Uploaded ${normalisePath(path)} (${buffer.length} bytes)`)
    })
  )

  server.registerTool(
    'create_upload_link',
    {
      title: 'Create upload link',
      description:
        'Get a link, valid for 15 minutes, that writes one binary file (image, PDF figure) into the project. ' +
        'Use this instead of upload_file when you have the file on disk or in a code sandbox: send the raw bytes with ' +
        '`curl -fsS --upload-file <local file> "<link>"`. Creates or replaces the file at path; missing folders are created. ' +
        'The link can be reused until it expires, always for the same path. ' +
        'A Word file (.docx) is not put into the project (Overleaf refuses them there) but kept for read_docx and import_docx for 7 days.',
      inputSchema: { project: projectArg, path: pathArg },
      annotations: { destructiveHint: true },
    },
    handle(async ({ project: ref, path }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const link = makeUploadLink(config, project._id.toString(), normalisePath(path), overleaf.userId)
      if (!link) throw new OverleafError('Upload links need PUBLIC_URL to be configured on the server')
      return text(link)
    })
  )

  server.registerTool(
    'delete_file',
    {
      title: 'Delete file',
      description: 'Delete a document, binary file or folder (with its contents) from a project.',
      inputSchema: { project: projectArg, path: pathArg },
      annotations: { destructiveHint: true },
    },
    handle(async ({ project: ref, path }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const entry = overleaf.findEntry(project, path)
      if (!entry) throw new OverleafError(`File not found: ${path}`)
      await overleaf.deleteContents(project._id.toString(), entry.path)
      return text(`Deleted ${entry.type} ${entry.path}`)
    })
  )

  server.registerTool(
    'trash_project',
    {
      title: 'Move project to trash',
      description:
        'Move a project to your Overleaf trash, as the Trash button in the project list does. ' +
        'Nothing is deleted: the project disappears from your list and can be restored with ' +
        'restore_project or from the Trash in Overleaf. Other members of a shared project keep it.',
      inputSchema: { project: projectArg },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    handle(async ({ project: ref }) => {
      const project = await overleaf.getProject(ref)
      const id = project._id.toString()
      if (overleaf.isTrashed(project)) {
        return text(`"${project.name}" (${id}) is already in the trash`)
      }
      await overleaf.setTrashed(project, true)
      return text(`Moved "${project.name}" (${id}) to the trash. Restore it with restore_project.`)
    })
  )

  server.registerTool(
    'restore_project',
    {
      title: 'Restore project from trash',
      description:
        'Take a project out of your Overleaf trash so that it appears in your project list again. ' +
        'Find trashed projects with list_projects and include_archived.',
      inputSchema: { project: projectArg },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    handle(async ({ project: ref }) => {
      const project = await overleaf.getProject(ref)
      const id = project._id.toString()
      if (!overleaf.isTrashed(project)) {
        return text(`"${project.name}" (${id}) is not in the trash`)
      }
      await overleaf.setTrashed(project, false)
      return text(`Restored "${project.name}" (${id}) from the trash`)
    })
  )

  server.registerTool(
    'create_project',
    {
      title: 'Create project',
      description:
        'Create a new project owned by the configured user, empty, with the content of main.tex, or from one of the ' +
        "server's templates (list_templates). Add further files with write_file and upload_file.",
      inputSchema: {
        name: z.string().min(1).max(150),
        main_tex: z.string().optional().describe('Content of main.tex'),
        template: z.string().optional().describe('Title or id of a template from list_templates, instead of main_tex'),
      },
    },
    handle(async ({ name, main_tex, template }) => {
      if (template) {
        if (main_tex != null) throw new OverleafError('Give either main_tex or template')
        overleaf.assertKeyMayCreate()
        // Templates are open to everybody, whoever owns the project
        return text(await copyProject(overleaf, await templates.open(template), name))
      }
      const projectId = await overleaf.createProject(name)
      if (main_tex != null) {
        await overleaf.putContents(projectId, 'main.tex', Buffer.from(main_tex, 'utf8'))
      }
      let project = await overleaf.getProject(projectId)
      if (!project.rootDoc_id && overleaf.findEntry(project, 'main.tex')) {
        await overleaf.setMainDocument(project, 'main.tex')
        project = await overleaf.getProject(projectId)
      }
      return text({
        id: projectId,
        name: project.name,
        mainDocument: overleaf.rootDocPath(project),
        entries: overleaf.tree(project).map(({ type, path }) => ({ type, path })),
      })
    })
  )

  server.registerTool(
    'list_templates',
    {
      title: 'List templates',
      description: 'Project templates that the admins of this server offer. Start a project from one with create_project.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    handle(async () => {
      const list = (await templates.list()).filter(x => x.project)
      return text(list.length ? list.map(({ id, title, description }) => ({ id, title, description: description || undefined })) : 'This server has no templates.')
    })
  )

  server.registerTool(
    'set_main_document',
    {
      title: 'Set main document',
      description:
        'Set the .tex file that Overleaf compiles and opens first. People who have the project open see the change after reloading.',
      inputSchema: { project: projectArg, path: pathArg },
    },
    handle(async ({ project: ref, path }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const mainPath = await overleaf.setMainDocument(project, path)
      return text(`Main document is now ${mainPath}`)
    })
  )

  server.registerTool(
    'compile',
    {
      title: 'Compile',
      description:
        'Compile the project with its current content, including unsaved changes from open editors. ' +
        'Returns status, errors, warnings and bad boxes with file and line, and a download link for the PDF. ' +
        'Repeated bad boxes at the same place are merged (count); overfull boxes come first, largest first.',
      inputSchema: {
        project: projectArg,
        root_file: z.string().optional().describe('Main .tex file, if not the project\'s main document'),
        compiler: z.enum(['pdflatex', 'latex', 'xelatex', 'lualatex']).optional(),
        draft: z.boolean().optional().describe('Draft mode: faster, images are left out'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, root_file, compiler, draft }) => {
      const project = await overleaf.getProject(ref)
      const projectId = project._id.toString()
      const { result, pdf } = await compileAndRemember(overleaf, compiles, project, {
        rootPath: root_file,
        compiler,
        draft,
      })
      const summary = summariseLog(result.logText)
      return text({
        status: result.status,
        error: result.error || undefined,
        compiler: result.compiler,
        mainFile: result.rootResourcePath,
        pdf: pdf ? makeDownloadLink(config, projectId, 'pdf', overleaf.userId) || 'available (set PUBLIC_URL for links)' : null,
        ...summary,
        logTail:
          result.status !== 'success' && summary.counts.errors === 0
            ? result.logText.split('\n').slice(-40).join('\n')
            : undefined,
      })
    })
  )

  server.registerTool(
    'view_pdf',
    {
      title: 'View PDF pages',
      description:
        'Look at pages of the compiled PDF as images, to check the layout: tables or figures that ' +
        'run over the margin, bad page breaks, how formulas and figures look. Uses the last compile ' +
        `done through this server and compiles first if there is none. At most ${MAX_PAGES_PER_CALL} pages per call.`,
      inputSchema: {
        project: projectArg,
        pages: z
          .string()
          .optional()
          .describe('Pages to show, e.g. "1", "3-5" or "2,7". Default: 1'),
        dpi: z
          .number()
          .int()
          .min(40)
          .max(200)
          .optional()
          .describe('Resolution. 100 (default) shows a whole page legibly; up to 200 for small details'),
        compile: z
          .boolean()
          .optional()
          .describe('Compile first so the PDF reflects the latest changes'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, pages, dpi = 100, compile }) => {
      const project = await overleaf.getProject(ref)
      const { response, compiled, last } = await fetchLastPdf(overleaf, compiles, project, { compileFirst: compile })
      const pdf = await openPdf(Buffer.from(await response.arrayBuffer()))
      try {
        let numbers
        try {
          numbers = parsePages(pages, pdf.numPages)
        } catch (err) {
          if (err instanceof PageSpecError) throw new OverleafError(err.message)
          throw err
        }
        const content = [
          {
            type: 'text',
            text:
              `"${project.name}": page(s) ${numbers.join(', ')} of ${pdf.numPages}, ` +
              `${compiled ? 'compiled just now' : `from the compile of ${last.at}`} ` +
              `(status ${last.status}).`,
          },
        ]
        for (const number of numbers) {
          const image = await renderPage(pdf, number, dpi)
          content.push({ type: 'text', text: `Page ${number}` })
          content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
        }
        return { content }
      } finally {
        await closePdf(pdf)
      }
    })
  )

  server.registerTool(
    'read_chat',
    {
      title: 'Read project chat',
      description:
        'Read the chat of a project in Overleaf (the chat panel in the editor), newest last. ' +
        'Collaborators may leave notes or requests there.',
      inputSchema: {
        project: projectArg,
        limit: z.number().int().min(1).max(200).optional().describe('Number of messages, default 30'),
        before: z
          .number()
          .int()
          .optional()
          .describe('Only messages before this timestamp (ms), to page back to older messages'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, limit = 30, before }) => {
      const project = await overleaf.getProject(ref)
      if (!overleaf.canChat(project)) {
        throw new OverleafError('You cannot use the chat of this project (joined with a read-only link)')
      }
      const messages = await overleaf.getChatMessages(project._id.toString(), { limit, before })
      if (!messages.length) return text(before ? 'No older messages' : 'The chat is empty')
      const users = await overleaf.getUsersById(messages.map(m => m.user_id))
      const lines = messages
        .slice()
        .reverse()
        .map(m => {
          const u = users.get(String(m.user_id))
          const name = u ? [u.first_name, u.last_name].filter(Boolean).join(' ') || u.email : 'deleted user'
          const at = new Date(m.timestamp).toISOString().replace('T', ' ').slice(0, 16)
          return `[${at} UTC] ${name}${u?.email ? ` <${u.email}>` : ''}: ${m.content}`
        })
      const oldest = messages[messages.length - 1].timestamp
      const more = messages.length === limit ? `\n\n(Older messages: call again with before=${oldest})` : ''
      return text(`Chat of "${project.name}":\n\n${lines.join('\n')}${more}`)
    })
  )

  server.registerTool(
    'post_chat_message',
    {
      title: 'Post to project chat',
      description:
        'Post a message to the chat of a project in Overleaf, for example review notes for the authors ' +
        'with file and line references, instead of changing the text yourself. The message appears ' +
        'under the name of the account this server works for, so say that it was written by an AI ' +
        'assistant. People who have the project open see it right away.',
      inputSchema: {
        project: projectArg,
        content: z.string().min(1).max(10000).describe('The message, plain text'),
      },
    },
    handle(async ({ project: ref, content }) => {
      const project = await overleaf.getProject(ref)
      if (!overleaf.canChat(project)) {
        throw new OverleafError('You cannot use the chat of this project (joined with a read-only link)')
      }
      const { live } = await overleaf.sendChatMessage(project._id.toString(), content)
      return text(
        `Posted to the chat of "${project.name}".` +
          (live ? '' : ' Open editors could not be notified; people see it after reloading.')
      )
    })
  )

  server.registerTool(
    'get_compile_log',
    {
      title: 'Get compile log',
      description: 'Return the raw LaTeX log of the last compile done through this server.',
      inputSchema: {
        project: projectArg,
        tail_lines: z.number().int().min(1).optional().describe('Only the last N lines'),
        filter: z.string().optional().describe('Only lines containing this text'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, tail_lines, filter }) => {
      const project = await overleaf.getProject(ref)
      const last = await compiles.get(project._id.toString())
      if (!last) throw new OverleafError('No compile yet; call compile first')
      let lines = last.logText.split('\n')
      if (filter) lines = lines.filter(line => line.includes(filter))
      if (tail_lines) lines = lines.slice(-tail_lines)
      return text(`Compile of ${last.at}, status ${last.status}\n\n${lines.join('\n')}`)
    })
  )

  server.registerTool(
    'get_download_link',
    {
      title: 'Get download link',
      description:
        'Get a link, valid for one hour, to download the project as ZIP or the PDF of the last compile.',
      inputSchema: {
        project: projectArg,
        kind: z.enum(['zip', 'pdf']),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, kind }) => {
      const project = await overleaf.getProject(ref)
      const projectId = project._id.toString()
      if (kind === 'pdf' && !(await compiles.get(projectId))?.pdfUrlPath) {
        throw new OverleafError('No PDF yet; call compile first')
      }
      const link = makeDownloadLink(config, projectId, kind, overleaf.userId)
      if (!link) throw new OverleafError('Downloads need PUBLIC_URL to be configured on the server')
      return text(link)
    })
  )
}
