// MCP tools for the bibliography: checking it and completing entries.

import { z } from 'zod'
import { OverleafError, normalisePath } from './overleaf.js'
import { handle, projectArg, text } from './tools.js'
import { BibtexError, fetchBibtex, normaliseDoi, parseEntry } from './bibtex.js'
import { checkBibliography, entryDoi, fieldsToAdd, insertFields, missingFields, parseBib, sameWork, scanLatex } from './bibCheck.js'
import { isLatexPath, isStylePath } from './latexText.js'

const MAX_BIB_FILE_BYTES = 10 * 1024 * 1024
const MAX_LISTED = 100
const MAX_COMPLETED = 20

/** Texts of the project's documents whose path passes the filter. */
export async function readDocs(overleaf, project, wanted) {
  const entries = overleaf.tree(project).filter(e => (e.type === 'doc' || e.type === 'file') && wanted(e.path, e.type))
  // One after another: document-updater answers parallel requests for one
  // project far more slowly (see buildCompileRequest)
  const out = []
  for (const entry of entries) {
    if (entry.type === 'doc') {
      out.push({ path: entry.path, id: entry.id, text: await overleaf.getDocText(project._id.toString(), entry.id) })
    } else {
      const buffer = await overleaf.getFileBuffer(project, entry)
      out.push({ path: entry.path, text: buffer.length > MAX_BIB_FILE_BYTES ? '' : buffer.toString('utf8') })
    }
  }
  return out
}

/** Drop empty lists and shorten long ones. */
export function compactReport(report) {
  const out = {}
  for (const [name, value] of Object.entries(report)) {
    if (value === false || value === null || (Array.isArray(value) && !value.length)) continue
    if (Array.isArray(value) && value.length > MAX_LISTED) {
      out[name] = value.slice(0, MAX_LISTED)
      out[`${name}Total`] = value.length
    } else out[name] = value
  }
  return out
}

export const bibliographyPaths = (path, type) => /\.bib$/i.test(path) || (type === 'doc' && (isLatexPath(path) || isStylePath(path)))

export async function bibliographyReport(overleaf, project) {
  const files = await readDocs(overleaf, project, bibliographyPaths)
  return checkBibliography(files, { mainPath: overleaf.rootDocPath(project) })
}

export function registerReferenceTools(server, overleaf) {
  server.registerTool(
    'check_bibliography',
    {
      title: 'Check bibliography',
      description:
        'Check the citations and .bib files of a project without compiling: citations without an entry (with similar ' +
        'keys), entries never cited, duplicate keys and works, missing required fields, unknown entry types and ' +
        'syntax problems, each with file and line. Knows citation commands that the project defines itself. Looks at all LaTeX files of the project, also ones the main ' +
        'document does not include. Entries that lack fields and have a DOI can be filled in with complete_references.',
      inputSchema: { project: projectArg },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref }) => {
      const report = await bibliographyReport(overleaf, await overleaf.getProject(ref))
      if (!report.bibFiles.length && !report.counts.entries && !report.counts.citedKeys) {
        return text('This project has no .bib file, no \\bibitem and no citations.')
      }
      const compact = compactReport(report)
      if (report.unknownSources) {
        compact.note = 'The document also loads a remote or computed bibliography, so "undefinedCitations" may be defined there.'
        delete compact.unknownSources
      }
      const problems = ['undefinedCitations', 'missingBibFiles', 'duplicateKeys', 'possibleDuplicates', 'incomplete', 'unknownTypes', 'syntaxProblems', 'unused']
      if (!problems.some(p => report[p].length)) compact.result = 'No problems found'
      return text(compact)
    })
  )

  server.registerTool(
    'complete_references',
    {
      title: 'Complete references from DOIs',
      description:
        'Add missing fields (journal, year, volume, pages …) to .bib entries that have a DOI, from the DOI ' +
        "registry's record. Existing fields are never changed. Without keys it takes the entries that lack required " +
        `fields. At most ${MAX_COMPLETED} entries per call.`,
      inputSchema: {
        project: projectArg,
        keys: z.array(z.string()).min(1).max(MAX_COMPLETED).optional().describe('Citation keys to complete. Default: entries with missing required fields'),
        bib_file: z.string().optional().describe('Only this .bib file'),
      },
    },
    handle(async ({ project: ref, keys, bib_file }) => {
      const project = await overleaf.getProject(ref, { write: true })
      const projectId = project._id.toString()
      const only = bib_file ? normalisePath(bib_file) : null
      const files = await readDocs(overleaf, project, bibliographyPaths)
      const biblatex = files.some(f => isLatexPath(f.path) && scanLatex(f.text).biblatex)
      const bibs = files.filter(f => /\.bib$/i.test(f.path) && (!only || f.path === only))
      if (!bibs.length) throw new OverleafError(only ? `File not found: ${only}` : 'The project has no .bib file')

      const all = bibs.flatMap(file => parseBib(file.text).entries.map(entry => ({ file, entry })))
      const find = key => all.find(x => x.entry.key === key)?.entry
      const results = []
      let chosen
      if (keys) {
        chosen = []
        for (const key of new Set(keys)) {
          const item = all.find(x => x.entry.key === key)
          if (!item) results.push({ key, status: 'not found' })
          else if (!entryDoi(item.entry)) results.push({ key, status: 'has no DOI' })
          else chosen.push(item)
        }
      } else {
        chosen = all.filter(x => !x.entry.broken && missingFields(x.entry, { biblatex, find }).length && entryDoi(x.entry))
      }
      const more = Math.max(0, chosen.length - MAX_COMPLETED)

      // Ask the registry first, then read the file again and change it, so
      // that slow answers do not hold an old version of the file
      const records = new Map()
      for (const { file, entry } of chosen.slice(0, MAX_COMPLETED)) {
        if (!file.id) {
          results.push({ key: entry.key, status: `${file.path} is an uploaded file; upload it as text to edit it` })
          continue
        }
        try {
          // One at a time: Crossref refuses parallel requests
          const record = parseEntry(await fetchBibtex(normaliseDoi(entryDoi(entry))))
          const title = record.fields.find(([n]) => n === 'title')?.[1]
          if (sameWork(entry.fields.get('title')?.value, title) === false) {
            results.push({ key: entry.key, status: 'skipped: the DOI belongs to another title', doiTitle: title.replace(/^[{"]+|[}"]+$/g, '') })
            continue
          }
          if (!records.has(file.path)) records.set(file.path, new Map())
          records.get(file.path).set(entry.key, record)
        } catch (err) {
          if (!(err instanceof BibtexError)) throw err
          results.push({ key: entry.key, status: 'failed', error: err.message })
        }
      }

      for (const [path, byKey] of records) {
        const file = bibs.find(f => f.path === path)
        const doc = await overleaf.getDoc(projectId, file.id)
        const content = doc.lines.join('\n')
        const additions = []
        const seen = new Set()
        for (const entry of parseBib(content).entries) {
          const record = byKey.get(entry.key)
          if (!record || seen.has(entry.key) || entry.broken) continue
          seen.add(entry.key)
          const fields = fieldsToAdd(entry, record)
          if (fields.length) additions.push({ entry, fields })
          for (const [name, value] of fields) entry.fields.set(name, { value })
          const missing = missingFields(entry, { biblatex, find })
          results.push({
            key: entry.key,
            status: fields.length ? 'completed' : 'nothing to add',
            added: fields.length ? fields.map(([name]) => name) : undefined,
            stillMissing: missing.length ? missing : undefined,
          })
        }
        if (additions.length) {
          const trackChanges = overleaf.wantsTrackChanges(project)
          await overleaf.changeDocText(projectId, file.id, doc, insertFields(content, additions), null, { trackChanges })
        }
      }
      if (!results.length) return text('No entry with a DOI lacks required fields.')
      return text({ results, more: more ? `${more} more entries can be completed; call again` : undefined })
    })
  )
}
