// Checks a project's bibliography without compiling: citations without an
// entry, entries never cited, duplicates and missing fields. Works on plain
// texts, so it needs neither Overleaf nor network access.

import { groupEnd, isLatexPath, isStylePath, lineIndex, maskLatex } from './latexText.js'

const MAX_EMBEDDED = 20
const NOT_ENTRIES = new Set(['comment', 'string', 'preamble'])

// ---------------------------------------------------------------------
// .bib files
// ---------------------------------------------------------------------

/**
 * Entries of a .bib file with positions, and syntax problems.
 * entry: { type, key, line, fields: Map(name → { value, end }), insertAt }
 * where insertAt is the position after the last field value (or the key).
 */
export function parseBib(text) {
  const lineAt = lineIndex(text)
  const entries = []
  const problems = []
  const entryRe = /@\s*([A-Za-z]+)\s*([{(])/g
  let m
  while ((m = entryRe.exec(text))) {
    const type = m[1].toLowerCase()
    const line = lineAt(m.index)
    const closing = m[2] === '{' ? '}' : ')'
    if (NOT_ENTRIES.has(type)) {
      // BibTeX has no real comments; @comment{…} is one in practice
      const end = m[2] === '{' ? groupEnd(text, entryRe.lastIndex - 1) : -1
      if (end !== -1) entryRe.lastIndex = end
      continue
    }
    const keyMatch = /\s*([^\s,{}()"]*)\s*/y
    keyMatch.lastIndex = entryRe.lastIndex
    const key = keyMatch.exec(text)[1]
    const entry = { type, key, line, fields: new Map(), insertAt: keyMatch.lastIndex }
    // After the key itself, not the spaces behind it
    while (entry.insertAt > entryRe.lastIndex && /\s/.test(text[entry.insertAt - 1])) entry.insertAt--
    let pos = keyMatch.lastIndex
    let problem = key ? null : 'the entry has no key'
    let closed = false
    while (pos < text.length) {
      while (/[\s,]/.test(text[pos] || '')) pos++
      if (text[pos] === closing) {
        closed = true
        pos++
        break
      }
      const fieldRe = /([A-Za-z][\w:+-]*)\s*=\s*/y
      fieldRe.lastIndex = pos
      const field = fieldRe.exec(text)
      if (!field) {
        problem ||= pos >= text.length ? null : `unexpected text at line ${lineAt(pos)}`
        break
      }
      const value = readValue(text, fieldRe.lastIndex)
      // A value that runs into the next entry misses a closing brace too
      if (!value || /\n[ \t]*@[A-Za-z]+\s*\{[^,{}\s]+,/.test(text.slice(fieldRe.lastIndex, value.end))) {
        problem ||= `the value of ${field[1]} (line ${lineAt(pos)}) is not closed`
        break
      }
      const name = field[1].toLowerCase()
      if (!entry.fields.has(name)) entry.fields.set(name, { value: value.text })
      entry.insertAt = value.end
      pos = value.end
      const next = /\s*/y
      next.lastIndex = pos
      next.exec(text)
      const after = text[next.lastIndex]
      if (after === '@') {
        problem ||= `the entry is not closed; a brace is missing, perhaps in ${field[1]} (line ${lineAt(pos)})`
        break
      }
      if (after !== undefined && after !== ',' && after !== closing) {
        problem ||= `a comma is missing after ${field[1]} (line ${lineAt(pos)})`
      }
    }
    if (!closed) {
      problem ||= 'the entry is not closed'
      // Continue at the next entry that starts a line
      const nextEntry = /^[ \t]*@\s*[A-Za-z]+\s*[{(]/gm
      nextEntry.lastIndex = m.index + m[0].length
      const found = nextEntry.exec(text)
      pos = found ? found.index : text.length
    }
    if (problem) problems.push({ key: key || null, line, problem })
    entry.broken = !closed
    if (key) entries.push(entry)
    entryRe.lastIndex = Math.max(pos, entryRe.lastIndex)
  }
  return { entries, problems }
}

/** A field value: {…}, "…", number or macro, also joined with #. */
function readValue(text, start) {
  let pos = start
  const parts = []
  for (;;) {
    let end
    if (text[pos] === '{') {
      end = groupEnd(text, pos)
      if (end === -1) return null
      parts.push(text.slice(pos + 1, end - 1))
    } else if (text[pos] === '"') {
      end = pos + 1
      while (end < text.length && text[end] !== '"') {
        if (text[end] === '\\') end += 2
        else if (text[end] === '{') {
          const close = groupEnd(text, end)
          if (close === -1) return null
          end = close
        } else end++
      }
      if (end >= text.length) return null
      end++
      parts.push(text.slice(pos + 1, end - 1))
    } else {
      const re = /[^\s,{}()"#=]+/y
      re.lastIndex = pos
      const m = re.exec(text)
      if (!m) return null
      end = re.lastIndex
      parts.push(m[0])
    }
    const joined = /\s*#\s*/y
    joined.lastIndex = end
    if (!joined.exec(text)) return { text: parts.join(''), end }
    pos = joined.lastIndex
  }
}

// ---------------------------------------------------------------------
// LaTeX files
// ---------------------------------------------------------------------

// Commands with "cite" in their name that take no keys
const NOT_CITING = /^(set|re)?cite(style|text|reset|index|delim|setup|counter|trackertrue|trackerfalse)$|^(declare|new|renew|provide)\w*cite/i

const isCiting = name => /[Cc]ite/.test(name) ? !NOT_CITING.test(name) : name === 'bibentry'

/**
 * Commands that the author defined, from all files (texts already masked):
 * Map(name → { body, args }), where args lists what each argument is,
 * 'm' for {…} and 'o' for […]; null for \let and other plain aliases.
 */
export function findDefinitions(maskedTexts) {
  const found = new Map()
  const definitionRe =
    /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(New|Renew|Provide|Declare)DocumentCommand)\*?\s*(?:\{\s*\\([A-Za-z@]+)\s*\}|\\([A-Za-z@]+))\s*|\\[gex]?def\s*\\([A-Za-z@]+)((?:#\d)*)\s*(?=\{)|\\let\s*\\([A-Za-z@]+)\s*=?\s*\\([A-Za-z@]+)/g
  for (const text of maskedTexts) {
    definitionRe.lastIndex = 0
    let m
    while ((m = definitionRe.exec(text))) {
      if (m[6]) {
        found.set(m[6], { body: `\\${m[7]}`, args: [] })
        continue
      }
      const name = m[2] || m[3] || m[4]
      let pos = definitionRe.lastIndex
      let args = []
      if (m[4]) args = Array(m[5].length / 2).fill('m')
      else if (m[1]) {
        // \NewDocumentCommand{\x}{s o m}{…}
        const end = text[pos] === '{' ? groupEnd(text, pos) : -1
        if (end === -1) continue
        args = argumentTypes(text.slice(pos + 1, end - 1))
        pos = skipSpace(text, end)
      } else {
        // \newcommand{\x}[2][default]{…}
        const count = /\[\s*(\d)\s*\]\s*/y
        count.lastIndex = pos
        const c = count.exec(text)
        if (c) {
          args = Array(Number(c[1])).fill('m')
          pos = count.lastIndex
          if (text[pos] === '[' && groupEnd(text, pos) !== -1) {
            args[0] = 'o'
            pos = skipSpace(text, groupEnd(text, pos))
          }
        }
      }
      const end = text[pos] === '{' ? groupEnd(text, pos) : -1
      if (end !== -1) found.set(name, { body: text.slice(pos + 1, end - 1), args })
    }
  }
  return found
}

/** "s o m O{x} m" → ['s', 'o', 'm', 'o', 'm'] */
function argumentTypes(spec) {
  const types = []
  for (let i = 0; i < spec.length; i++) {
    const ch = spec[i]
    if (/[\s+>!]/.test(ch)) continue
    if (ch === '{') {
      const end = groupEnd(spec, i)
      if (end === -1) break
      i = end - 1
    } else types.push(ch === 's' ? 's' : ch === 'm' ? 'm' : 'o')
  }
  return types
}

/**
 * Which arguments of the author's own commands hold citation keys:
 * Map(name → [{ group, template }]): the group-th {…} (from 0) goes into
 * template at #, e.g. "#" or "book:#". 'same' for another name of a citing
 * command; an empty list for commands that do not cite.
 */
export function ownCitingCommands(definitions) {
  const own = new Map()
  // Definitions may build on each other, in any order: first only use what
  // is known for sure, and when that leads no further, go by the names
  let byName = false
  for (let round = 0; round < 8; round++) {
    let changed = false
    for (const [name, { body, args }] of definitions) {
      if (own.has(name)) continue
      const alias = /^\s*\\([A-Za-z]+)\*?\s*$/.exec(body)?.[1]
      if (alias && !args.length) {
        // \let\oldcite\cite usually comes before \cite is changed
        const target = isCiting(alias) ? 'same' : own.get(alias)
        if (target && target.length) {
          own.set(name, target)
          changed = true
        }
        continue
      }
      const uses = []
      for (const { raw } of citedGroups(body, own, byName ? undefined : definitions)) {
        for (const part of raw.split(',')) {
          const number = /^[^#\\{}]*#(\d)[^#\\{}]*$/.exec(part)?.[1]
          if (!number || args[number - 1] !== 'm') continue
          const group = args.slice(0, number - 1).filter(a => a === 'm').length
          uses.push({ group, template: part.trim().replace(/#\d/, '#') })
        }
      }
      if (uses.length) {
        own.set(name, uses)
        changed = true
      }
    }
    if (!changed && byName) break
    if (!changed) byName = true
  }
  // \citeneeded and the like: defined here, and nothing in them cites
  for (const [name, { body }] of definitions) if (!own.has(name) && !/cite|@/i.test(body)) own.set(name, [])
  return own
}

/** The {…} groups with citation keys in a text: [{ raw, offset, name }]. */
function* citedGroups(masked, own = new Map(), definitions = new Map()) {
  const commandRe = /\\([A-Za-z]+)\*?/g
  let m
  while ((m = commandRe.exec(masked))) {
    const name = m[1]
    let rule = own.get(name)
    if (rule === undefined) {
      if (!isCiting(name)) continue
      // Changed by the author, in a way that is not understood (yet)
      if (definitions.has(name)) continue
      rule = 'same'
    }
    if (rule !== 'same') {
      const groups = []
      let pos = commandRe.lastIndex
      const needed = Math.max(-1, ...rule.map(u => u.group))
      while (groups.length <= needed) {
        const start = skipOptional(masked, pos, '[')
        const end = masked[start] === '{' ? groupEnd(masked, start) : -1
        if (end === -1) break
        groups.push({ start: start + 1, text: masked.slice(start + 1, end - 1) })
        pos = end
      }
      for (const { group, template } of rule) {
        const g = groups[group]
        if (g) yield { raw: g.text, offset: g.start, name, template }
      }
      continue
    }
    const several = /cites$/i.test(name)
    let pos = commandRe.lastIndex
    let skipGroups = /volcites?$/i.test(name) ? 1 : 0
    for (;;) {
      const start = skipOptional(masked, pos)
      if (masked[start] !== '{') break
      const end = groupEnd(masked, start)
      if (end === -1) break
      pos = end
      if (skipGroups > 0) {
        skipGroups--
        continue
      }
      yield { raw: masked.slice(start + 1, end - 1), offset: start + 1, name, template: '#' }
      if (!several) break
      if (/volcites$/i.test(name)) skipGroups = 1
    }
  }
}

/**
 * Citations, bibliography files and \bibitem keys of a LaTeX file. own: see
 * ownCitingCommands.
 */
export function scanLatex(text, own = new Map()) {
  const masked = maskLatex(text)
  const lineAt = lineIndex(text)
  const citations = []
  const bibliographies = []
  const bibitems = []
  let citesAll = false

  let m
  for (const { raw, offset, name, template } of citedGroups(masked, own)) {
    let at = offset
    for (const part of raw.split(',')) {
      const key = part.trim()
      if (key === '*' && name === 'nocite') citesAll = true
      // "#1" and macros: the body of the author's own commands
      else if (key && !/[#\\{}\s*]/.test(key)) {
        citations.push({ key: template.replace('#', () => key), line: lineAt(at + part.indexOf(key)), command: name })
      }
      at += part.length + 1
    }
  }

  const loadRe = /\\(bibliography|addbibresource|addglobalbib|addsectionbib|newbibliography)\s*(?=[[{])/g
  while ((m = loadRe.exec(masked))) {
    const optionsStart = skipSpace(masked, loadRe.lastIndex)
    const start = skipOptional(masked, optionsStart)
    const end = masked[start] === '{' ? groupEnd(masked, start) : -1
    if (end === -1) continue
    const remote = /location\s*=\s*remote/.test(masked.slice(optionsStart, start))
    const names = masked.slice(start + 1, end - 1)
    for (const file of m[1] === 'bibliography' ? names.split(',') : [names]) {
      if (file.trim()) bibliographies.push({ file: file.trim(), line: lineAt(m.index), remote })
    }
  }

  const itemRe = /\\bibitem(?![A-Za-z])/g
  while ((m = itemRe.exec(masked))) {
    const start = skipOptional(masked, itemRe.lastIndex)
    const end = masked[start] === '{' ? groupEnd(masked, start) : -1
    const key = end === -1 ? '' : masked.slice(start + 1, end - 1).trim()
    if (key && !/[#\\]/.test(key)) bibitems.push({ key, line: lineAt(m.index) })
  }

  // \begin{filecontents}{refs.bib}: a .bib file inside the document
  const embedded = []
  const embeddedRe = /\\begin\s*\{(filecontents\*?)\}\s*(?:\[[^\]]{0,500}\])?\s*\{([^}]+\.bib)\}/g
  while (embedded.length < MAX_EMBEDDED && (m = embeddedRe.exec(text))) {
    // Commented out?
    if (masked[m.index] !== '\\') continue
    const end = text.indexOf(`\\end{${m[1]}}`, embeddedRe.lastIndex)
    embedded.push({
      path: m[2].trim(),
      text: text.slice(embeddedRe.lastIndex, end === -1 ? undefined : end),
      lineOffset: lineAt(embeddedRe.lastIndex) - 1,
    })
  }

  return {
    citations,
    bibliographies,
    bibitems,
    embedded,
    citesAll,
    biblatex: /\\addbibresource|\\(usepackage|RequirePackage)\s*(\[[^\]]{0,500}\])?\s*\{[^}]{0,500}\bbiblatex\b/.test(masked),
  }
}

function skipSpace(text, pos) {
  while (/\s/.test(text[pos] || '')) pos++
  return pos
}

/** Skip spaces and [..] / (..) arguments. */
function skipOptional(text, pos, kinds = '[(') {
  for (;;) {
    pos = skipSpace(text, pos)
    if (!text[pos] || !kinds.includes(text[pos])) return pos
    const end = groupEnd(text, pos)
    if (end === -1) return pos
    pos = end
  }
}

// ---------------------------------------------------------------------
// Required fields
// ---------------------------------------------------------------------

const PERSON = 'author|editor'
const YEAR = 'year|date'
const JOURNAL = 'journal|journaltitle'
const SCHOOL = 'school|institution'

// Fields every style needs; "a|b" means one of them. The second list only
// applies to BibTeX (biblatex does not ask for them).
const REQUIRED = {
  article: [['author', 'title', JOURNAL, YEAR], []],
  book: [[PERSON, 'title', YEAR], ['publisher']],
  mvbook: [[PERSON, 'title', YEAR], []],
  booklet: [['title'], []],
  collection: [['editor', 'title', YEAR], []],
  proceedings: [['title', YEAR], []],
  inbook: [[PERSON, 'title', YEAR], ['chapter|pages', 'publisher']],
  incollection: [['author', 'title', 'booktitle', YEAR], ['publisher']],
  inproceedings: [['author', 'title', 'booktitle', YEAR], []],
  conference: [['author', 'title', 'booktitle', YEAR], []],
  manual: [['title'], []],
  mastersthesis: [['author', 'title', SCHOOL, YEAR], []],
  phdthesis: [['author', 'title', SCHOOL, YEAR], []],
  thesis: [['author', 'title', SCHOOL, YEAR], []],
  techreport: [['author', 'title', 'institution', YEAR], []],
  report: [['author', 'title', 'institution', YEAR], []],
  unpublished: [['author', 'title'], ['note']],
  online: [['title', 'url|doi|eprint'], []],
  electronic: [['title', 'url|doi|eprint'], []],
  www: [['title', 'url|doi|eprint'], []],
  patent: [['author', 'title', 'number', YEAR], []],
  misc: [['title|howpublished|note'], []],
}

const OTHER_TYPES = new Set(
  ('artwork audio bibnote bookinbook commentary customa customb customc customd custome customf dataset image ' +
    'jurisdiction legislation legal letter movie music mvcollection mvproceedings mvreference performance periodical ' +
    'reference inreference review set software standard suppbook suppcollection suppperiodical video xdata ' +
    'ieeetranbstctl control').split(' ')
)

const filled = field => Boolean(field && field.value.replace(/[{}\s~]/g, ''))

/** Missing required fields of an entry, e.g. ["year", "journal"]. */
export function missingFields(entry, { biblatex = false, find = () => null } = {}) {
  const rules = REQUIRED[entry.type]
  if (!rules) return []
  // Fields can be inherited: booktitle from the title of the proceedings
  const parents = [...splitKeys(entry.fields.get('crossref')), ...splitKeys(entry.fields.get('xdata'))].map(find).filter(Boolean)
  const has = name =>
    filled(entry.fields.get(name)) ||
    parents.some(p => filled(p.fields.get(name)) || (name === 'booktitle' && filled(p.fields.get('title'))))
  return [...rules[0], ...(biblatex ? [] : rules[1])].filter(r => !r.split('|').some(has)).map(r => r.replace('|', ' or '))
}

function splitKeys(field) {
  return field ? field.value.split(',').map(k => k.trim()).filter(Boolean) : []
}

export function entryDoi(entry) {
  const value = entry.fields.get('doi')?.value.trim()
  return value ? value.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').replace(/\\_/g, '_') : null
}

/** Letters and digits of a title, lower case, for comparing. */
export function plainTitle(value = '') {
  return value
    .replace(/\\[A-Za-z]+\s*|\\./g, '')
    .replace(/<[^>]*>/g, '')
    .normalize('NFD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/ +/g, ' ')
    .trim()
    .toLowerCase()
}

// ---------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------

const MAX_USES = 5

/**
 * files: [{ path, text }] with the LaTeX and .bib files of a project;
 * mainPath: the main document, which bibliography paths are relative to.
 */
export function checkBibliography(files, { mainPath = null } = {}) {
  const bibs = files.filter(f => /\.bib$/i.test(f.path)).map(f => ({ path: f.path, lineOffset: 0, ...parseBib(f.text) }))
  // Style files of the project only matter for the commands they define
  const own = ownCitingCommands(findDefinitions(files.filter(f => isLatexPath(f.path) || isStylePath(f.path)).map(f => maskLatex(f.text))))
  const latex = files.filter(f => isLatexPath(f.path)).map(f => ({ path: f.path, ...scanLatex(f.text, own) }))
  for (const file of latex) {
    for (const e of file.embedded) {
      bibs.push({ path: e.path, in: file.path, lineOffset: e.lineOffset, ...parseBib(e.text) })
    }
  }
  const biblatex = latex.some(f => f.biblatex)
  const where = (bib, line) => `${bib.in || bib.path}:${line + bib.lineOffset}`

  // Which .bib files the documents load
  const mainDir = mainPath?.includes('/') ? mainPath.slice(0, mainPath.lastIndexOf('/') + 1) : ''
  const loaded = new Set()
  const missingBibFiles = []
  let unknownSources = false
  for (const file of latex) {
    const ownDir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/') + 1) : ''
    for (const { file: name, line, remote } of file.bibliographies) {
      if (remote || /^https?:/i.test(name) || /[\\#]/.test(name)) {
        unknownSources = true
        continue
      }
      const withExtension = /\.bib$/i.test(name) ? name : `${name}.bib`
      const candidates = [mainDir, '', ownDir].map(dir => resolvePath(dir + withExtension))
      const bib = bibs.find(b => candidates.includes(b.path))
      if (bib) loaded.add(bib)
      else missingBibFiles.push({ file: withExtension, at: `${file.path}:${line}` })
    }
  }
  const active = loaded.size ? bibs.filter(b => loaded.has(b)) : bibs
  const notLoaded = bibs.filter(b => !active.includes(b))

  const entries = active.flatMap(bib => bib.entries.map(entry => ({ bib, entry })))
  const byKey = new Map()
  const names = new Map()
  for (const item of entries) {
    if (!byKey.has(item.entry.key)) byKey.set(item.entry.key, item)
    for (const key of [item.entry.key, ...splitKeys(item.entry.fields.get('ids'))]) if (!names.has(key)) names.set(key, item.entry.key)
  }
  const find = key => byKey.get(names.get(key))?.entry
  const bibitems = latex.flatMap(f => f.bibitems.map(b => ({ ...b, at: `${f.path}:${b.line}` })))
  const itemKeys = new Set(bibitems.map(b => b.key))

  // Citations without an entry
  const uses = new Map()
  for (const file of latex) {
    for (const c of file.citations) {
      if (!uses.has(c.key)) uses.set(c.key, [])
      uses.get(c.key).push(`${file.path}:${c.line}`)
    }
  }
  const known = [...names.keys(), ...itemKeys]
  const undefinedCitations = []
  for (const [key, at] of uses) {
    if (names.has(key) || itemKeys.has(key)) continue
    const elsewhere = notLoaded.find(b => b.entries.some(e => e.key === key))
    undefinedCitations.push({
      key,
      usedAt: at.slice(0, MAX_USES),
      uses: at.length > MAX_USES ? at.length : undefined,
      hint: elsewhere ? `the entry is in ${elsewhere.path}, which no document loads` : undefined,
      similar: elsewhere || undefinedCitations.length >= 100 ? undefined : similarKeys(key, known),
    })
  }

  // Entries never cited; parents of cited entries count as cited
  const cited = new Set()
  const visit = key => {
    const name = names.get(key)
    if (!name || cited.has(name)) return
    cited.add(name)
    const { fields } = byKey.get(name).entry
    for (const f of ['crossref', 'xref', 'xdata', 'entryset', 'related']) splitKeys(fields.get(f)).forEach(visit)
  }
  for (const key of uses.keys()) visit(key)
  const citesAll = latex.some(f => f.citesAll)
  const unused = citesAll
    ? []
    : [
        ...[...byKey.values()]
          .filter(({ entry }) => !cited.has(entry.key) && !['xdata', 'ieeetranbstctl', 'control'].includes(entry.type))
          .map(({ bib, entry }) => ({ key: entry.key, at: where(bib, entry.line) })),
        ...bibitems.filter(b => !uses.has(b.key)).map(b => ({ key: b.key, at: b.at })),
      ]

  // Duplicates: the same key (BibTeX ignores case), DOI, or title and year
  const duplicateKeys = groups(
    [...entries.map(({ bib, entry }) => ({ key: entry.key, at: where(bib, entry.line) })), ...bibitems],
    x => x.key.toLowerCase()
  ).map(g => ({ key: [...new Set(g.map(x => x.key))].join(', '), at: g.map(x => x.at) }))
  const distinct = [...byKey.values()].map(({ bib, entry }) => ({ entry, key: entry.key, at: where(bib, entry.line) }))
  const sameDoi = groups(distinct, x => entryDoi(x.entry)?.toLowerCase())
  const inSameDoi = new Set(sameDoi.map(g => g.map(x => x.key).sort().join('\n')))
  const sameTitle = groups(distinct, x => {
    const title = plainTitle(x.entry.fields.get('title')?.value)
    const year = /\d{4}/.exec((x.entry.fields.get('year') || x.entry.fields.get('date'))?.value || '')?.[0]
    return title.length >= 10 ? `${title} ${year || ''} ${x.entry.type}` : null
  }).filter(g => !inSameDoi.has(g.map(x => x.key).sort().join('\n')))
  const brief = g => ({ keys: g.map(x => x.key), at: g.map(x => x.at) })

  const incomplete = []
  const unknownTypes = []
  for (const { bib, entry } of entries) {
    if (entry.broken) continue
    if (!REQUIRED[entry.type] && !OTHER_TYPES.has(entry.type)) {
      unknownTypes.push({ key: entry.key, type: entry.type, at: where(bib, entry.line) })
    }
    const missing = missingFields(entry, { biblatex, find })
    if (missing.length) {
      incomplete.push({ key: entry.key, type: entry.type, missing, doi: entryDoi(entry) || undefined, at: where(bib, entry.line) })
    }
  }

  return {
    system: biblatex ? 'biblatex' : 'bibtex',
    bibFiles: active.map(b => b.path),
    notLoadedBibFiles: notLoaded.map(b => b.path),
    missingBibFiles,
    unknownSources,
    citesAll,
    counts: { entries: byKey.size + bibitems.length, citedKeys: uses.size },
    undefinedCitations,
    unused,
    duplicateKeys,
    possibleDuplicates: [
      ...sameDoi.map(g => ({ reason: 'same DOI', ...brief(g) })),
      ...sameTitle.map(g => ({ reason: 'same title', ...brief(g) })),
    ],
    incomplete,
    unknownTypes,
    syntaxProblems: active.flatMap(b => b.problems.map(p => ({ key: p.key, problem: p.problem, at: where(b, p.line) }))),
  }
}

function resolvePath(path) {
  const out = []
  for (const part of path.split('/')) {
    if (part === '..') out.pop()
    else if (part && part !== '.') out.push(part)
  }
  return out.join('/')
}

/** Lists of two or more items with the same (non-empty) id. */
function groups(items, idOf) {
  const map = new Map()
  for (const item of items) {
    const id = idOf(item)
    if (!id) continue
    if (!map.has(id)) map.set(id, [])
    map.get(id).push(item)
  }
  return [...map.values()].filter(g => g.length > 1)
}

/** Up to three keys that differ only in case or by a typo. */
function similarKeys(key, known) {
  const lower = key.toLowerCase()
  const allowed = key.length >= 6 ? 2 : 1
  const found = known
    .filter(k => Math.abs(k.length - key.length) <= allowed)
    .map(k => ({ k, d: k.toLowerCase() === lower ? 0 : distance(lower, k.toLowerCase(), allowed) }))
    .filter(x => x.d <= allowed)
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map(x => x.k)
  return found.length ? found : undefined
}

/** Edit distance, or max + 1 if it is larger. */
function distance(a, b, max) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    if (Math.min(...next) > max) return max + 1
    row = next
  }
  return row[b.length]
}

// ---------------------------------------------------------------------
// Completing entries
// ---------------------------------------------------------------------

// Fields taken over from the DOI record: [field, other names, only for types]
const COMPLETABLE = [
  ['author', []],
  ['title', []],
  ['journal', ['journaltitle'], ['article']],
  ['booktitle', [], ['inproceedings', 'conference', 'incollection', 'inbook']],
  ['publisher', [], ['book', 'mvbook', 'inbook', 'incollection', 'collection', 'proceedings', 'inproceedings', 'conference']],
  ['institution', ['school'], ['techreport', 'report', 'thesis']],
  ['school', ['institution'], ['phdthesis', 'mastersthesis']],
  ['year', ['date']],
  ['volume', [], ['article']],
  ['number', ['issue'], ['article']],
  ['pages', [], ['article', 'inproceedings', 'conference', 'incollection', 'inbook']],
]

/**
 * Fields an entry lacks and the DOI record has. Never replaces a field.
 * record: a parsed entry of bibtex.js, with raw values like "{Nature}".
 */
export function fieldsToAdd(entry, record) {
  const from = new Map(record.fields)
  const add = []
  for (const [name, aliases, types] of COMPLETABLE) {
    if (types && !types.includes(entry.type)) continue
    if ([name, ...aliases].some(n => entry.fields.has(n))) continue
    if (name === 'author' && entry.fields.has('editor')) continue
    let value = from.get(name)
    if (name === 'pages') value = value?.replace(/[\u2013\u2014]/g, '--')
    if (value && value.replace(/[{}"\s]/g, '')) add.push([name, value])
  }
  return add
}

/** Whether two titles plausibly name the same work (null: cannot tell). */
export function sameWork(a, b) {
  const [x, y] = [plainTitle(a), plainTitle(b)]
  if (!x || !y) return null
  if (x.includes(y) || y.includes(x)) return true
  const [wx, wy] = [new Set(x.split(' ')), new Set(y.split(' '))]
  const common = [...wx].filter(w => wy.has(w)).length
  return common / Math.min(wx.size, wy.size) >= 0.6
}

/** The .bib text with fields added: additions is a list of { entry, fields }. */
export function insertFields(text, additions) {
  let out = text
  for (const { entry, fields } of [...additions].sort((a, b) => b.entry.insertAt - a.entry.insertAt)) {
    if (!fields.length) continue
    // Same indentation as the entry's last field
    const before = out.slice(0, entry.insertAt)
    const indent = /\n([ \t]+)[A-Za-z][\w:+-]*\s*=/.exec(before.slice(before.lastIndexOf('@')))?.[1] || '  '
    const added = fields.map(([name, value]) => `,\n${indent}${name} = ${value}`).join('')
    out = before + added + out.slice(entry.insertAt)
  }
  return out
}
