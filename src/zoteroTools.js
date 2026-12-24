// MCP tools for the Zotero libraries of the person the key belongs to.

import { z } from 'zod'
import { handle, projectArg, text } from './tools.js'
import { formatEntry, parseEntry, scanBib, suggestKey, uniqueKey } from './bibtex.js'
import { appendEntries, citeHint, openBibFile } from './bibFile.js'
import { parseBib, plainTitle, scanLatex } from './bibCheck.js'
import { isLatexPath } from './latexText.js'
import { readDocs } from './referenceTools.js'
import { ZoteroClient, ZoteroError, describeItem, pinnedKey } from './zotero.js'

const MAX_IMPORT = 200
const MAX_GROUPS_SEARCHED = 10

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
        'the most recently changed items. Take items over into a project with import_from_zotero.',
      inputSchema: {
        query: z.string().optional().describe('Words from the title, names or the year'),
        everything: z.boolean().optional().describe('Also search abstracts, tags and full texts'),
        library: z.string().optional().describe('Zotero group (name or id) or "My Library". Default: all'),
        collection: z.string().optional().describe('Only this collection (name or path; needs library unless it is in the own library)'),
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ query, everything, library, collection, limit = 25 }) => {
      const zotero = await connect()
      const libraries =
        library || collection ? [await zotero.library(library)] : (await zotero.libraries()).slice(0, MAX_GROUPS_SEARCHED + 1)
      const out = []
      for (const lib of libraries) {
        const found = await unlessForbidden(library, async () => {
          const within = collection ? await zotero.collection(lib, collection) : undefined
          return zotero.search(lib, { query, everything, collection: within, limit })
        })
        if (found?.items.length) out.push({ library: lib.name, total: found.total, items: found.items.map(describeItem) })
      }
      return text(out.length ? out : 'Nothing found in Zotero')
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
        const doi = raw('doi')?.replace(/[{}"]/g, '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/\\_/g, '_').toLowerCase()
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
