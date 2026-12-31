// MCP tools for Word files: import a .docx as LaTeX, read one with its
// tracked changes and comments, and export a project as .docx.

import { z } from 'zod'
import { OverleafError, normalisePath } from './overleaf.js'
import { handle, makeSignedLink, pathArg, projectArg, text } from './tools.js'
import { NOT_CONFIGURED, docxToLatex, projectToDocx, readDocxText } from './pandoc.js'

const MAX_DOCX_BYTES = 50 * 1024 * 1024
const MAX_TEXT_CHARS = 200_000

/** The signed-link kind for a .docx export with these options. */
export function docxKind({ root = '', numbered = '0', csl = '', refdoc = '' } = {}) {
  return `docx:${JSON.stringify([root, numbered === '1' ? '1' : '0', csl, refdoc])}`
}

/** Options of a .docx link from its query, as projectToDocx takes them. */
export function docxOptions(query) {
  return {
    rootPath: query.root || undefined,
    numberSections: query.numbered === '1',
    cslPath: query.csl || undefined,
    referenceDocPath: query.refdoc || undefined,
  }
}

/**
 * A .docx from the project, or one sent with create_upload_link (Overleaf
 * does not take those into the project). Returns { path, buffer }.
 */
async function readDocx(overleaf, wordFiles, project, path) {
  const entry = overleaf.findEntry(project, path)
  if (!entry) {
    const stored = /\.docx$/i.test(path) && (await wordFiles?.get(project._id.toString(), normalisePath(path)))
    if (stored) return { path: normalisePath(path), buffer: stored }
    throw new OverleafError(
      `File not found: ${path}. Upload the .docx in Overleaf or send it with create_upload_link (kept 7 days, not shown in list_files).`
    )
  }
  if (entry.type !== 'file' || !/\.docx$/i.test(entry.path)) {
    throw new OverleafError(`${entry.path} is not a Word file (.docx)`)
  }
  const buffer = await overleaf.getFileBuffer(project, entry)
  if (buffer.length > MAX_DOCX_BYTES) throw new OverleafError('The Word file is larger than 50 MB')
  return { path: entry.path, buffer }
}

function requirePandoc(pandoc) {
  if (!pandoc?.enabled) throw new OverleafError(NOT_CONFIGURED)
}

export function registerDocxTools(server, overleaf, { config, pandoc, wordFiles = null }) {
  server.registerTool(
    'export_docx',
    {
      title: 'Export as Word file',
      description:
        'Convert the project to a Word file (.docx) for co-authors without LaTeX, and get a download link valid for one hour. ' +
        'The link converts the current state again when opened. Text, sections, lists, tables, footnotes, equations ' +
        '(as Word equations), figures (PDF figures as pictures) and citations (formatted from the .bib files) are kept; ' +
        'layout, document class and unsupported packages are not. Lists the LaTeX that pandoc skipped. ' +
        'To bring the co-author\'s changes back, read the returned .docx with read_docx.',
      inputSchema: {
        project: projectArg,
        root_file: z.string().optional().describe('Main .tex file; default: the main document of the project'),
        number_sections: z.boolean().optional().describe('Number the headings (default false)'),
        csl: z.string().optional().describe('Citation style: path of a .csl file in the project; default Chicago author-date'),
        reference_doc: z
          .string()
          .optional()
          .describe('Path of a .docx in the project whose styles (fonts, headings, margins) the result takes, e.g. a journal\'s Word template'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, root_file, number_sections, csl, reference_doc }) => {
      requirePandoc(pandoc)
      const project = await overleaf.getProject(ref)
      const projectId = project._id.toString()
      if (!config.publicUrl) throw new OverleafError('Downloads need PUBLIC_URL to be configured on the server')
      const { buffer, messages, notes, root } = await projectToDocx(pandoc, overleaf, project, {
        rootPath: root_file,
        numberSections: number_sections,
        cslPath: csl,
        referenceDocPath: reference_doc,
      })
      const params = {
        root: root_file ? normalisePath(root_file) : '',
        numbered: number_sections ? '1' : '0',
        csl: csl ? normalisePath(csl) : '',
        refdoc: reference_doc ? normalisePath(reference_doc) : '',
      }
      for (const key of Object.keys(params)) if (!params[key] || params[key] === '0') delete params[key]
      const link = makeSignedLink(config, projectId, docxKind(params), overleaf.userId, 'project.docx', params)
      return text({ link, root, bytes: buffer.length, ...messages, ...(notes.length ? { notes } : {}) })
    })
  )

  server.registerTool(
    'import_docx',
    {
      title: 'Import Word file',
      description:
        'Convert a Word file (.docx) in the project to LaTeX: writes <name>.tex, the images to <name>-media/ and, ' +
        'when the file has Zotero or Mendeley citations, <name>.bib with \\citep. The .docx is uploaded in Overleaf or ' +
        'sent with create_upload_link (Overleaf keeps those outside the project, list_files does not show them). Word\'s tracked changes are accepted (or rejected); comments are ' +
        'not imported, read_docx shows them. To merge a co-author\'s edits into an existing paper, use read_docx and ' +
        'edit_file instead.',
      inputSchema: {
        project: projectArg,
        path: pathArg.describe('Path of the .docx in the project'),
        target: z.string().optional().describe('Path of the .tex to write; default: the .docx path with .tex'),
        body_only: z
          .boolean()
          .optional()
          .describe('true: only the text, to \\input into an existing document; default: a complete document with preamble'),
        track_changes: z.enum(['accept', 'reject']).optional().describe('What to do with Word\'s tracked changes (default accept)'),
        overwrite: z.boolean().optional().describe('Replace an existing .tex, .bib or media folder of the same name (default false)'),
      },
      annotations: { destructiveHint: true },
    },
    handle(async ({ project: ref, path, target, body_only, track_changes, overwrite }) => {
      requirePandoc(pandoc)
      const project = await overleaf.getProject(ref, { write: true })
      const projectId = project._id.toString()
      const { path: docxPath, buffer } = await readDocx(overleaf, wordFiles, project, path)
      const texPath = normalisePath(target || docxPath.replace(/\.docx$/i, '.tex'))
      if (!/\.tex$/i.test(texPath)) throw new OverleafError('target must end in .tex')
      const stem = texPath.replace(/\.tex$/i, '')
      const existing = [texPath, `${stem}.bib`, `${stem}-media`].map(p => overleaf.findEntry(project, p)).filter(Boolean)
      if (existing.some(e => e.type === 'folder' && e.path === texPath)) throw new OverleafError(`${texPath} is a folder`)
      if (existing.length && !overwrite) {
        throw new OverleafError(`Already in the project: ${existing.map(e => e.path).join(', ')}. Pass overwrite: true to replace, or another target.`)
      }

      const result = await docxToLatex(pandoc, buffer, { texPath, bodyOnly: body_only, trackChanges: track_changes || 'accept' })
      const written = []
      const write = async (filePath, content) => {
        const current = overleaf.findEntry(project, filePath)
        if (current?.type === 'doc') await overleaf.replaceDocText(project, current.id, content, false)
        else await overleaf.putContents(projectId, filePath, Buffer.from(content, 'utf8'))
        written.push(filePath)
      }
      await write(texPath, result.tex)
      if (result.bib) await write(`${stem}.bib`, result.bib)
      for (const image of result.media) {
        await overleaf.putContents(projectId, image.path, image.buffer)
      }
      if (result.media.length) written.push(`${stem}-media/ (${result.media.length} images)`)
      const notes = [...result.notes]
      if (body_only && result.bib) notes.push(`Add \\bibliography{${stem}} (natbib) where the references should appear.`)
      return text({ written, ...result.messages, ...(notes.length ? { notes } : {}) })
    })
  )

  server.registerTool(
    'read_docx',
    {
      title: 'Read Word file',
      description:
        'Read a Word file (.docx) in the project as text, by default as Markdown in which Word\'s tracked changes and ' +
        'comments are marked: [text]{.insertion author=...}, [text]{.deletion author=...}, and ' +
        '[comment]{.comment-start id=... author=...}commented text[]{.comment-end id=...}. Use it to see what a ' +
        'co-author changed in an exported .docx and carry it over with edit_file (track_changes: true makes each ' +
        'change a suggestion in Overleaf). The .docx is uploaded in Overleaf or sent with create_upload_link.',
      inputSchema: {
        project: projectArg,
        path: pathArg.describe('Path of the .docx in the project'),
        format: z.enum(['markdown', 'latex']).optional().describe('markdown (default; shows changes and comments) or latex'),
        track_changes: z
          .enum(['all', 'accept', 'reject'])
          .optional()
          .describe('all (default): mark insertions, deletions and comments; accept or reject: the text after or before the changes'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, path, format, track_changes }) => {
      requirePandoc(pandoc)
      const project = await overleaf.getProject(ref)
      const { buffer } = await readDocx(overleaf, wordFiles, project, path)
      const result = await readDocxText(pandoc, buffer, { format: format || 'markdown', trackChanges: track_changes || 'all' })
      const header = [`${result.trackedChanges} tracked change(s), ${result.comments} comment(s) in the Word file.`]
      if (format === 'latex' && track_changes !== 'accept' && track_changes !== 'reject' && (result.trackedChanges || result.comments)) {
        header.push('LaTeX output cannot mark changes: insertions and deletions both appear as plain text. Use format markdown to see them.')
      }
      for (const [name, list] of Object.entries(result.messages)) header.push(`${name}: ${list.join('; ')}`)
      let body = result.text
      if (body.length > MAX_TEXT_CHARS) {
        body = `${body.slice(0, MAX_TEXT_CHARS)}\n\n[… cut after ${MAX_TEXT_CHARS} of ${result.text.length} characters]`
      }
      return text(`${header.join('\n')}\n\n${body}`)
    })
  )
}
