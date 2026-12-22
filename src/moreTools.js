// MCP tools for history, word count, moving files, renaming and copying
// projects, and references from DOIs.

import { createTwoFilesPatch } from 'diff'
import { z } from 'zod'
import { OverleafError, normalisePath } from './overleaf.js'
import { handle, pathArg, projectArg, text } from './tools.js'
import {
  BibtexError,
  fetchBibtex,
  formatEntry,
  normaliseDoi,
  parseEntry,
  scanBib,
  suggestKey,
  uniqueKey,
} from './bibtex.js'

const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
const MAX_INLINE_IMAGE_BYTES = 1024 * 1024
const MAX_DIFF_CHARS = 60000

function userName(users, id) {
  const u = users.get(String(id))
  if (!u) return 'unknown user'
  return [u.first_name, u.last_name].filter(Boolean).join(' ') || u.email
}

function utc(ts) {
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

const ORIGINS = {
  'git-bridge': 'via MCP or Git',
  mcp: 'via MCP',
  dropbox: 'via Dropbox',
  github: 'via GitHub',
  'file-upload': 'file upload',
  'history-resync': 'history repair',
}

function describeOps(ops = []) {
  return ops.map(op => {
    if (op.add) return `added ${op.add.pathname}`
    if (op.remove) return `deleted ${op.remove.pathname}`
    if (op.rename) return `renamed ${op.rename.pathname} → ${op.rename.newPathname}`
    return JSON.stringify(op)
  })
}

export function formatHistory(updates, labels, users) {
  const labelsByVersion = new Map()
  for (const label of labels) {
    const list = labelsByVersion.get(label.version) || []
    list.push(label)
    labelsByVersion.set(label.version, list)
  }
  return updates.map(u => {
    const who = (u.meta?.users || []).map(id => userName(users, id)).join(', ') || 'unknown user'
    const origin = u.meta?.origin?.kind ? ` (${ORIGINS[u.meta.origin.kind] || u.meta.origin.kind})` : ''
    const what = [
      u.pathnames?.length ? `edited ${u.pathnames.join(', ')}` : null,
      ...describeOps((u.project_ops || []).slice().sort((a, b) => a.atV - b.atV)),
    ].filter(Boolean)
    const labelText = (labelsByVersion.get(u.toV) || [])
      .map(l => ` [label "${l.comment}" by ${userName(users, l.user_id)}]`)
      .join('')
    return `v${u.fromV} → v${u.toV}  ${utc(u.meta.end_ts)}  ${who}${origin}: ${what.join('; ') || 'no file changes'}${labelText}`
  })
}

/** Write content to a path: replace a doc's text in place, else create or replace the file. */
async function writePath(overleaf, project, path, buffer, isText) {
  const projectId = project._id.toString()
  const entry = overleaf.findEntry(project, path)
  if (entry?.type === 'folder') throw new OverleafError(`${path} is a folder`)
  if (entry?.type === 'doc' && isText) {
    await overleaf.setDocText(projectId, entry.id, buffer.toString('utf8'))
    return
  }
  await overleaf.putContents(projectId, path, buffer)
}

export function registerMoreTools(server, overleaf) {
  // ---------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------

  server.registerTool(
    'list_history',
    {
      title: 'List history',
      description:
        "List the project's history like Overleaf's History view, newest first: who changed which files " +
        'when, and named versions (labels). Each entry shows the version before and after the change ' +
        '(v12 → v15). To undo a change, restore the files as they were at its first version.',
      inputSchema: {
        project: projectArg,
        limit: z.number().int().min(1).max(100).optional().describe('Roughly how many entries, default 20'),
        before: z.number().int().optional().describe('Only changes before this timestamp (ms), to page back'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, limit = 20, before }) => {
      const project = await overleaf.getProject(ref)
      const projectId = project._id.toString()
      await overleaf.flushHistory(projectId)
      const [{ updates, nextBeforeTimestamp }, labels, version] = await Promise.all([
        overleaf.getHistoryUpdates(projectId, { before, minCount: limit }),
        overleaf.getHistoryLabels(projectId),
        overleaf.getCurrentVersion(projectId),
      ])
      const users = await overleaf.getUsersById([
        ...updates.flatMap(u => u.meta?.users || []),
        ...labels.map(l => l.user_id),
      ])
      const lines = formatHistory(updates, labels, users)
      const more = nextBeforeTimestamp ? `\n\n(Older changes: call again with before=${nextBeforeTimestamp})` : ''
      return text(
        `History of "${project.name}", current version v${version}:\n\n` +
          (lines.length ? lines.join('\n') : 'No changes recorded') +
          more
      )
    })
  )

  server.registerTool(
    'read_file_version',
    {
      title: 'Read file at a version',
      description:
        'Read a file as it was at a version from list_history. Text comes back as text, images up to 1 MB as images.',
      inputSchema: {
        project: projectArg,
        path: pathArg,
        version: z.number().int().min(0),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, path, version }) => {
      const project = await overleaf.getProject(ref)
      await overleaf.flushHistory(project._id.toString())
      const file = await overleaf.getFileAtVersion(project, version, path)
      if (!file) throw new OverleafError(`${normalisePath(path)} did not exist at version ${version}`)
      if (file.type === 'text') return text(`${normalisePath(path)} at v${version}\n\n${file.content}`)
      const extension = path.split('.').pop().toLowerCase()
      if (IMAGE_TYPES[extension] && file.buffer.length <= MAX_INLINE_IMAGE_BYTES) {
        return {
          content: [
            { type: 'text', text: `${normalisePath(path)} at v${version} (${file.buffer.length} bytes)` },
            { type: 'image', data: file.buffer.toString('base64'), mimeType: IMAGE_TYPES[extension] },
          ],
        }
      }
      return text({ path: normalisePath(path), version, type: 'binary file', bytes: file.buffer.length })
    })
  )

  server.registerTool(
    'diff_file',
    {
      title: 'Compare file versions',
      description:
        'Show what changed in a text file between two versions from list_history, as a unified diff. ' +
        'Without to_version, compares with the current content.',
      inputSchema: {
        project: projectArg,
        path: pathArg,
        from_version: z.number().int().min(0),
        to_version: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, path, from_version, to_version }) => {
      const project = await overleaf.getProject(ref)
      const projectId = project._id.toString()
      await overleaf.flushHistory(projectId)
      const to = to_version ?? (await overleaf.getCurrentVersion(projectId))
      const [a, b] = await Promise.all([
        overleaf.getFileAtVersion(project, from_version, path),
        overleaf.getFileAtVersion(project, to, path),
      ])
      if (!a && !b) throw new OverleafError(`${normalisePath(path)} exists at neither version`)
      if (a?.type === 'binary' || b?.type === 'binary') {
        const size = f => (f ? `${f.buffer?.length ?? f.content.length} bytes` : 'missing')
        return text(`${path} is a binary file: v${from_version} ${size(a)}, v${to} ${size(b)}`)
      }
      const before = a?.content ?? ''
      const after = b?.content ?? ''
      if (before === after) return text(`${normalisePath(path)} is the same at v${from_version} and v${to}`)
      let patch = createTwoFilesPatch(
        `${normalisePath(path)}@v${from_version}${a ? '' : ' (missing)'}`,
        `${normalisePath(path)}@v${to}${b ? '' : ' (missing)'}`,
        before,
        after,
        '',
        '',
        { context: 3 }
      )
      if (patch.length > MAX_DIFF_CHARS) {
        patch = patch.slice(0, MAX_DIFF_CHARS) + '\n… (diff cut off; compare smaller version ranges)'
      }
      return text(patch)
    })
  )

  server.registerTool(
    'restore_file',
    {
      title: 'Restore file from history',
      description:
        'Put a file back as it was at a version from list_history. The restore is a new change, so it can be ' +
        'undone the same way. A file that did not exist at that version is deleted. Open editors update live.',
      inputSchema: {
        project: projectArg,
        path: pathArg,
        version: z.number().int().min(0),
      },
      annotations: { destructiveHint: true },
    },
    handle(async ({ project: ref, path, version }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const projectId = project._id.toString()
      await overleaf.flushHistory(projectId)
      const old = await overleaf.getFileAtVersion(project, version, path)
      const current = overleaf.findEntry(project, path)
      if (!old) {
        if (!current) throw new OverleafError(`${normalisePath(path)} exists neither now nor at version ${version}`)
        await overleaf.deleteContents(projectId, current.path)
        return text(`${current.path} did not exist at v${version}, so it was deleted`)
      }
      if (current?.type === 'doc' && old.type === 'binary') {
        await overleaf.deleteContents(projectId, current.path)
      }
      const buffer = old.type === 'text' ? Buffer.from(old.content, 'utf8') : old.buffer
      await writePath(overleaf, project, path, buffer, old.type === 'text')
      return text(`Restored ${normalisePath(path)} as it was at v${version}`)
    })
  )

  server.registerTool(
    'label_version',
    {
      title: 'Label version',
      description:
        'Give the current version (or another one) a name in the project history, like "Label this version" ' +
        'in Overleaf. Useful before larger changes, so it is easy to go back.',
      inputSchema: {
        project: projectArg,
        name: z.string().min(1).max(200),
        version: z.number().int().min(0).optional().describe('Default: the current version'),
      },
    },
    handle(async ({ project: ref, name, version }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const projectId = project._id.toString()
      await overleaf.flushHistory(projectId)
      const v = version ?? (await overleaf.getCurrentVersion(projectId))
      await overleaf.createLabel(projectId, v, name)
      return text(`Labelled v${v} of "${project.name}" as "${name}"`)
    })
  )

  // ---------------------------------------------------------------------
  // Word count
  // ---------------------------------------------------------------------

  server.registerTool(
    'word_count',
    {
      title: 'Word count',
      description:
        "Count words like Overleaf's Word Count (texcount), on the current content including unsaved " +
        'changes. Counts the main document and the files it includes.',
      inputSchema: {
        project: projectArg,
        file: z.string().optional().describe("A .tex file to count instead of the project's main document"),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, file }) => {
      const project = await overleaf.getProject(ref)
      const c = await overleaf.wordCount(project, file)
      return text({
        file: c.file,
        words: c.textWords + c.headWords + c.outside,
        wordsInText: c.textWords,
        wordsInHeadings: c.headWords,
        wordsOutsideText: c.outside,
        headings: c.headers,
        floats: c.elements,
        inlineMath: c.mathInline,
        displayMath: c.mathDisplay,
        warnings: c.messages || undefined,
        note: 'words is the sum of words in text, headings and outside the text (captions and similar).',
      })
    })
  )

  // ---------------------------------------------------------------------
  // Moving files, renaming and copying projects
  // ---------------------------------------------------------------------

  server.registerTool(
    'move_file',
    {
      title: 'Move or rename file',
      description:
        'Move or rename a file or folder in a project, e.g. "intro.tex" → "chapters/introduction.tex". ' +
        'Missing folders are created. Overleaf records it as a new file and the deletion of the old one; ' +
        'remember to update \\input, \\include and \\includegraphics paths.',
      inputSchema: {
        project: projectArg,
        from: pathArg,
        to: z.string().describe('New path'),
        overwrite: z.boolean().optional().describe('Replace an existing file at the new path'),
      },
      annotations: { destructiveHint: true },
    },
    handle(async ({ project: ref, from, to, overwrite = false }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const projectId = project._id.toString()
      const source = overleaf.findEntry(project, from)
      if (!source) throw new OverleafError(`File not found: ${from}`)
      const target = normalisePath(to)
      if (target === source.path) throw new OverleafError('The new path is the same as the old one')
      if (source.type === 'folder' && (target + '/').startsWith(source.path + '/')) {
        throw new OverleafError('A folder cannot be moved into itself')
      }
      const entries =
        source.type === 'folder'
          ? overleaf.tree(project).filter(e => e.path.startsWith(source.path + '/') && e.type !== 'folder')
          : [source]
      const moves = entries.map(e => ({
        entry: e,
        to: source.type === 'folder' ? target + e.path.slice(source.path.length) : target,
      }))
      for (const { to: path } of moves) {
        const existing = overleaf.findEntry(project, path)
        if (existing?.type === 'folder') throw new OverleafError(`${path} is a folder`)
        if (existing && !overwrite) {
          throw new OverleafError(`${path} already exists. Nothing was moved; pass overwrite to replace it.`)
        }
      }
      const mainPath = overleaf.rootDocPath(project)
      // Copy everything first, delete only once all copies exist
      for (const { entry, to: path } of moves) {
        const buffer = await overleaf.readEntry(project, entry)
        await writePath(overleaf, project, path, buffer, entry.type === 'doc')
      }
      await overleaf.deleteContents(projectId, source.path)
      const moved = moves.find(m => m.entry.path === mainPath)
      if (moved) {
        const updated = await overleaf.getProject(projectId)
        await overleaf.setMainDocument(updated, moved.to)
      }
      return text(
        `Moved ${source.path} → ${target}` +
          (source.type === 'folder' ? ` (${moves.length} file(s))` : '') +
          (moved ? `. The main document is now ${moved.to}.` : '')
      )
    })
  )

  server.registerTool(
    'rename_project',
    {
      title: 'Rename project',
      description: 'Rename a project. Only its owner can do this.',
      inputSchema: { project: projectArg, name: z.string().min(1).max(150) },
    },
    handle(async ({ project: ref, name }) => {
      const project = await overleaf.getProject(ref)
      if (project._access !== 'owner') throw new OverleafError('Only the owner can rename a project')
      const newName = await overleaf.renameProject(project, name)
      return text(`Renamed "${project.name}" to "${newName}"`)
    })
  )

  server.registerTool(
    'copy_project',
    {
      title: 'Copy project',
      description:
        'Make a copy of a project with all its files, owned by you, like "Copy" in Overleaf. ' +
        'The copy starts with a fresh history and is not shared with anyone.',
      inputSchema: { project: projectArg, name: z.string().min(1).max(150).describe('Name of the copy') },
    },
    handle(async ({ project: ref, name }) => {
      const project = await overleaf.getProject(ref)
      const entries = overleaf.tree(project).filter(e => e.type !== 'folder')
      const mainPath = overleaf.rootDocPath(project)
      const newId = await overleaf.createProject(name.trim())
      let copied = 0
      const skipped = []
      for (const entry of entries) {
        try {
          await overleaf.putContents(newId, entry.path, await overleaf.readEntry(project, entry))
          copied++
        } catch (err) {
          if (!(err instanceof OverleafError)) throw err
          skipped.push(`${entry.path}: ${err.message}`)
        }
      }
      const copy = await overleaf.getProject(newId)
      if (mainPath && overleaf.findEntry(copy, mainPath)) await overleaf.setMainDocument(copy, mainPath)
      await overleaf.copyProjectSettings(project, newId)
      return text({
        id: newId,
        name: copy.name,
        copiedFiles: copied,
        mainDocument: mainPath,
        skipped: skipped.length ? skipped : undefined,
      })
    })
  )

  // ---------------------------------------------------------------------
  // References
  // ---------------------------------------------------------------------

  server.registerTool(
    'add_reference',
    {
      title: 'Add reference from DOI',
      description:
        'Look up DOIs (articles, books, arXiv papers …) and add their BibTeX entries to a .bib file of the ' +
        'project. Returns the citation keys for \\cite. Entries whose DOI is already in the file are not added again.',
      inputSchema: {
        project: projectArg,
        dois: z.array(z.string()).min(1).max(20).describe('DOIs, e.g. "10.1038/nature14539" or doi.org links; arXiv papers also as "arXiv:1706.03762"'),
        bib_file: z
          .string()
          .optional()
          .describe('The .bib file. Default: the only .bib file of the project, or references.bib'),
        key: z.string().regex(/^[^\s,{}%#~\\]+$/).optional().describe('Citation key to use (only with one DOI)'),
      },
    },
    handle(async ({ project: ref, dois, bib_file, key }) => {
      if (key && dois.length > 1) throw new OverleafError('A key can only be given for a single DOI')
      const project = await overleaf.getProject(ref, { write: true })
      const projectId = project._id.toString()
      let bibPath = bib_file ? normalisePath(bib_file) : null
      if (!bibPath) {
        const bibs = overleaf.tree(project).filter(e => e.type === 'doc' && e.path.endsWith('.bib'))
        if (bibs.length > 1) {
          throw new OverleafError(`The project has several .bib files (${bibs.map(b => b.path).join(', ')}); choose one with bib_file`)
        }
        bibPath = bibs[0]?.path || 'references.bib'
      }
      if (!bibPath.endsWith('.bib')) throw new OverleafError('bib_file must end in .bib')
      const entry = overleaf.findEntry(project, bibPath)
      if (entry && entry.type !== 'doc') throw new OverleafError(`${bibPath} is not a text file`)
      const doc = entry ? await overleaf.getDoc(projectId, entry.id) : null
      let content = doc ? doc.lines.join('\n') : ''
      const { keys, dois: known } = scanBib(content)

      const results = []
      const added = []
      for (const input of dois) {
        let doi
        try {
          doi = normaliseDoi(input)
        } catch (err) {
          results.push({ doi: input, error: err.message })
          continue
        }
        const existing = known.get(doi.toLowerCase())
        if (existing) {
          results.push({ doi, key: existing, status: 'already in the file' })
          continue
        }
        try {
          const parsed = parseEntry(await fetchBibtex(doi))
          if (!parsed.fields.some(([name]) => name === 'doi')) parsed.fields.push(['doi', `{${doi}}`])
          parsed.key = uniqueKey(key || suggestKey(parsed), keys)
          keys.add(parsed.key)
          known.set(doi.toLowerCase(), parsed.key)
          const title = parsed.fields.find(([n]) => n === 'title')?.[1]?.replace(/^[{"]+|[}"]+$/g, '')
          added.push(formatEntry(parsed))
          results.push({ doi, key: parsed.key, status: 'added', title })
        } catch (err) {
          if (!(err instanceof BibtexError)) throw err
          results.push({ doi, error: err.message })
        }
      }
      if (added.length) {
        content = (content.trimEnd() ? content.trimEnd() + '\n\n' : '') + added.join('\n\n') + '\n'
        if (doc) await overleaf.changeDocText(projectId, entry.id, doc, content)
        else await writePath(overleaf, project, bibPath, Buffer.from(content, 'utf8'), true)
      }
      return text({
        bibFile: bibPath,
        results,
        hint: added.length
          ? `Cite with \\cite{${results.filter(r => r.status === 'added').map(r => r.key).join(',')}}. ` +
            `Make sure the document loads ${bibPath} (\\bibliography or \\addbibresource).`
          : undefined,
      })
    })
  )
}
