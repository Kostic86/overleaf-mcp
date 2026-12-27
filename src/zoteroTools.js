// MCP tools for the Zotero libraries of the person the key belongs to.

import { z } from 'zod'
import { handle, projectArg, text } from './tools.js'
import { formatEntry, parseEntry, scanBib, suggestKey, uniqueKey } from './bibtex.js'
import { appendEntries, citeHint, openBibFile } from './bibFile.js'
import { checkBibliography, parseBib, plainTitle, scanLatex } from './bibCheck.js'
import { isLatexPath } from './latexText.js'
import { bibliographyPaths, readDocs } from './referenceTools.js'
import { ZoteroClient, ZoteroError, describeItem, pinnedKey } from './zotero.js'

const MAX_IMPORT = 200
const MAX_GROUPS_SEARCHED = 10
const MAX_COMPARED = 5000
const MAX_LISTED = 200
const ABSTRACT_CHARS = 400

// Of no use for citing; "file" holds paths on the person's computer
const DROPPED_FIELDS = new Set(['abstract', 'file', 'keywords', 'annote', 'annotation', 'copyright', 'rights', 'timestamp'])

const libraryArg = z.string().optional().describe('Zotero group (name or id). Default: the own library')

export function registerZoteroTools(server, overleaf, { store, config, userId, fetchFn }) {
  async function connect() {
    const page = `${config.publicUrl || ''}/mcp/keys`
    const account = await store.get(userId)
    if (!account) throw new ZoteroError(`Zotero is not connected. The user can connect it at ${page} (section Zotero).`, 'not-connected')
    if (!account.apiKey) throw new ZoteroError(`The stored Zotero key can no longer be read (the server token changed). Please connect Zotero again at ${page}.`, 'not-connected')
    return new ZoteroClient({ apiKey: account.apiKey, zoteroUserId: account.zoteroUserId, baseUrl: config.zoteroUrl, fetchFn })
  }

  server.registerTool(
    'list_zotero_libraries',
    {
      title: 'List Zotero libraries',
      description: "The user's Zotero library and groups with their collections.",
      inputSchema: { library: z.string().optional().describe('Only this group (name or id), or "My Library"') },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ library }) => {
      const zotero = await connect()
      const libraries = library ? [await zotero.library(library)] : (await zotero.libraries()).slice(0, MAX_GROUPS_SEARCHED + 1)
      const out = []
      for (const lib of libraries) {
        out.push({
          library: lib.name,
          groupId: lib.group || undefined,
          collections: await unlessForbidden(library, async () => (await zotero.collections(lib)).map(c => ({ path: c.path, items: c.items }))),
        })
      }
      return text(out)
    })
  )

  server.registerTool(
    'search_zotero',
    {
      title: 'Search Zotero',
      description:
        "Search the user's Zotero libraries by title, creator and year (or everything, with full text). Without query: " +
        'the most recently changed items. With project, items already in its .bib files are marked. Take items over ' +
        'into a project with import_from_zotero; to see everything a project is missing, use compare_with_zotero.',
      inputSchema: {
        query: z.string().optional().describe('Words from the title, names or the year'),
        everything: z.boolean().optional().describe('Also search abstracts, tags and full texts'),
        library: z.string().optional().describe('Zotero group (name or id) or "My Library". Default: all'),
        collection: z.string().optional().describe('Only this collection (name or path; needs library unless it is in the own library)'),
        limit: z.number().int().min(1).max(100).optional(),
        project: projectArg.optional().describe('Mark the items that this project\'s .bib files already hold (inProject: citation key)'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ query, everything, library, collection, limit = 25, project: ref }) => {
      const known = ref ? await projectBibliography(overleaf, await overleaf.getProject(ref)) : null
      const zotero = await connect()
      const libraries =
        library || collection ? [await zotero.library(library)] : (await zotero.libraries()).slice(0, MAX_GROUPS_SEARCHED + 1)
      const out = []
      for (const lib of libraries) {
        const found = await unlessForbidden(library, async () => {
          const within = collection ? await zotero.collection(lib, collection) : undefined
          return zotero.search(lib, { query, everything, collection: within, limit })
        })
        if (found?.items.length) {
          out.push({ library: lib.name, total: found.total, items: found.items.map(item => ({ ...describeItem(item), inProject: known?.find(item)?.key })) })
        }
      }
      return text(out.length ? out : 'Nothing found in Zotero')
    })
  )

  server.registerTool(
    'compare_with_zotero',
    {
      title: 'Compare a project with Zotero',
      description:
        "Compare the .bib files of a project with the user's Zotero library or one collection: which works are " +
        'already in the project, which are in Zotero but missing from the project, which .bib entries are not in ' +
        'Zotero, and which citations have no entry (with the Zotero item when its pinned citation key matches). ' +
        'Works are matched by DOI, else by title and year, like import_from_zotero does. Looks at up to ' +
        `${MAX_COMPARED} works, so also large libraries. With abstracts, missing works come with the start of ` +
        'their abstract, to judge which fit the project. Take missing works over with import_from_zotero.',
      inputSchema: {
        project: projectArg,
        library: libraryArg,
        collection: z.string().optional().describe('Only this collection (name or path), without its subcollections. Default: the whole library'),
        query: z.string().optional().describe('Only works matching these words in title, names or year'),
        abstracts: z.boolean().optional().describe('Add the start of the abstract to missing works'),
        max: z.number().int().min(1).max(MAX_COMPARED).optional().describe('Most works to look at in Zotero, newest changes first. Default 1000'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ project: ref, library, collection, query, abstracts, max = 1000 }) => {
      const project = await overleaf.getProject(ref)
      const known = await projectBibliography(overleaf, project)
      const zotero = await connect()
      const lib = await zotero.library(library)
      const within = collection ? await zotero.collection(lib, collection) : undefined
      const { items, total, complete } = await zotero.works(lib, { collection: within, query, max })

      const present = []
      const missing = []
      const matched = new Set()
      for (const item of items) {
        const entry = known.find(item)
        const work = describeItem(item)
        if (entry) {
          matched.add(entry)
          present.push({ item: work.key, key: entry.key, title: work.title, cited: !known.unused.has(entry.key) })
        } else {
          const abstract = abstracts && item.data.abstractNote ? shorten(item.data.abstractNote, ABSTRACT_CHARS) : undefined
          missing.push({ ...work, abstract })
        }
      }
      const byPinnedKey = new Map(items.map(item => [pinnedKey(item), item]).filter(([key]) => key))
      const notInZotero = known.entries
        .filter(e => !matched.has(e))
        .map(e => ({ key: e.key, title: plainText(e.fields.get('title')?.value), file: e.file }))
      const cut = (list, name) => (list.length > MAX_LISTED ? { [name]: list.slice(0, MAX_LISTED), [`${name}Total`]: list.length } : { [name]: list })

      return text({
        project: project.name,
        bibFiles: known.bibFiles,
        zotero: {
          library: lib.name,
          collection: within?.path,
          query: query || undefined,
          looked_at: items.length,
          total,
          note: complete ? undefined : `Only the ${items.length} most recently changed of ${total} works were looked at; raise max to see more`,
        },
        counts: { inProject: present.length, missingFromProject: missing.length, notInZotero: notInZotero.length, citedWithoutEntry: known.report.undefinedCitations.length },
        ...cut(missing, 'missingFromProject'),
        ...cut(present, 'inProject'),
        // Only meaningful when all of the library was looked at
        ...(complete && !within && !query
          ? cut(notInZotero, 'notInZotero')
          : { notInZoteroNote: 'Not listed: only part of the library was looked at (collection, query or max)' }),
        citedWithoutEntry: known.report.undefinedCitations.slice(0, MAX_LISTED).map(c => {
          const item = byPinnedKey.get(c.key)
          return { key: c.key, usedAt: c.usedAt, zotero: item ? { item: item.key, title: describeItem(item).title } : undefined }
        }),
        hint: missing.length ? 'Add missing works with import_from_zotero (items: their keys).' : undefined,
      })
    })
  )

  server.registerTool(
    'import_from_zotero',
    {
      title: 'Import from Zotero',
      description:
        "Add works from the user's Zotero to a .bib file of the project: single items (keys from search_zotero) or a " +
        'whole collection. Works already in the file are left alone. Returns the citation keys for \\cite; citation ' +
        'keys pinned in Zotero are kept.',
      inputSchema: {
        project: projectArg,
        items: z.array(z.string().regex(/^[A-Z0-9]{8}$/, 'Zotero item keys have 8 characters')).min(1).max(100).optional().describe('Item keys from search_zotero'),
        collection: z.string().optional().describe('Collection (name or path) to take over instead of items'),
        library: libraryArg,
        bib_file: z.string().optional().describe('The .bib file. Default: the only .bib file of the project, or references.bib'),
      },
      annotations: { openWorldHint: true },
    },
    handle(async ({ project: ref, items: itemKeys, collection, library, bib_file }) => {
      if (Boolean(itemKeys) === Boolean(collection)) throw new ZoteroError('Give either items or collection')
      const project = await overleaf.getProject(ref, { write: true })
      const zotero = await connect()
      const lib = await zotero.library(library)
      const latex = await readDocs(overleaf, project, (path, type) => type === 'doc' && isLatexPath(path))
      const format = latex.some(f => scanLatex(f.text).biblatex) ? 'biblatex' : 'bibtex'

      let works
      let total = null
      if (collection) {
        const found = await zotero.exportCollection(lib, await zotero.collection(lib, collection), format, MAX_IMPORT)
        works = found.items
        total = found.total
      } else works = await zotero.exportItems(lib, itemKeys, format)

      const bib = await openBibFile(overleaf, project, bib_file)
      const { keys, dois } = scanBib(bib.content)
      const titles = new Map(parseBib(bib.content).entries.map(e => [workId(name => e.fields.get(name)?.value), e.key]).filter(([id]) => id))
      const results = []
      const added = []
      for (const item of works) {
        const title = item.data.title
        let entry
        try {
          entry = parseEntry(item[format] || '')
        } catch {
          results.push({ item: item.key, title, status: 'Zotero has no BibTeX for this item' })
          continue
        }
        entry.fields = entry.fields.filter(([name]) => !DROPPED_FIELDS.has(name))
        const raw = name => entry.fields.find(([n]) => n === name)?.[1]
        const doi = doiId(raw('doi'))
        const id = workId(raw)
        const existing = (doi && dois.get(doi)) || titles.get(id)
        if (existing) {
          results.push({ item: item.key, title, key: existing, status: 'already in the file' })
          continue
        }
        entry.key = uniqueKey(pinnedKey(item) || suggestKey(entry), keys)
        keys.add(entry.key)
        if (doi) dois.set(doi, entry.key)
        if (id) titles.set(id, entry.key)
        added.push(formatEntry(entry))
        results.push({ item: item.key, title, key: entry.key, status: 'added' })
      }
      for (const key of itemKeys || []) {
        if (!works.some(w => w.key === key)) results.push({ item: key, status: `not found in ${lib.name}` })
      }
      await appendEntries(overleaf, project, bib, added)
      return text({
        bibFile: bib.path,
        library: lib.name,
        results,
        note: total !== null && total > MAX_IMPORT ? `Only the first ${MAX_IMPORT} of ${total} items were looked at` : undefined,
        hint: citeHint(bib, results.filter(r => r.status === 'added').map(r => r.key)),
      })
    })
  )
}

/**
 * What a project's .bib files hold, to recognise Zotero items in it.
 * find(item) → the .bib entry of the same work, or null.
 */
export async function projectBibliography(overleaf, project) {
  const files = await readDocs(overleaf, project, bibliographyPaths)
  const report = checkBibliography(files, { mainPath: overleaf.rootDocPath(project) })
  const bibFiles = files.filter(f => /\.bib$/i.test(f.path))
  const entries = bibFiles.flatMap(f => parseBib(f.text).entries.map(e => ({ ...e, file: f.path })))
  const byDoi = new Map()
  const byWork = new Map()
  for (const entry of entries) {
    const doi = doiId(entry.fields.get('doi')?.value)
    if (doi && !byDoi.has(doi)) byDoi.set(doi, entry)
    const id = workId(name => entry.fields.get(name)?.value)
    if (id && !byWork.has(id)) byWork.set(id, entry)
  }
  return {
    bibFiles: bibFiles.map(f => f.path),
    entries,
    report,
    unused: new Set(report.unused.map(u => u.key)),
    find(item) {
      const d = item.data
      const doi = doiId(d.DOI || /^\s*DOI:\s*(\S+)/im.exec(d.extra || '')?.[1])
      return (doi && byDoi.get(doi)) || byWork.get(workId(name => ({ title: d.title, date: d.date })[name])) || null
    },
  }
}

/** A DOI as it is compared: without braces, resolver and escapes, lower case. */
function doiId(value) {
  if (!value) return null
  const doi = value.replace(/[{}"]/g, '').trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').replace(/\\_/g, '_').toLowerCase()
  return doi || null
}

const plainText = (value = '') => value.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim() || undefined
const shorten = (value, n) => (value.length > n ? `${value.slice(0, n).replace(/\s+\S*$/, '')} …` : value)

/** Title and year, to recognise a work without DOI. */
function workId(field) {
  const title = plainTitle(field('title'))
  const year = /\d{4}/.exec(field('year') || field('date') || '')?.[0]
  return title ? `${title} ${year || ''}` : null
}

/** A group the key may not read should not spoil the others, unless it was asked for. */
async function unlessForbidden(askedFor, fn) {
  try {
    return await fn()
  } catch (err) {
    if (!askedFor && err instanceof ZoteroError && err.code === 'forbidden') return undefined
    throw err
  }
}
