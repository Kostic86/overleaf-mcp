// Word (.docx) import and export through pandoc.
//
// pandoc runs as its own container (pandoc/minimal with `pandoc server`), so
// the image of this server stays small for everybody who does not need it.
// pandoc's server mode does no file or network access: every file a
// conversion needs travels in the request.

import { OverleafError, normalisePath } from './overleaf.js'
import { readZip, ZipError } from './zipRead.js'
import { closePdf, openPdf, renderPage } from './pdfrender.js'

const MAX_EXPORT_BYTES = 100 * 1024 * 1024
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_PDF_FIGURES = 60
const PDF_FIGURE_DPI = 150
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif']
const GRAPHICS_EXTENSIONS = ['', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.PDF', '.PNG', '.JPG', '.JPEG']
// Text files pandoc may need: \input, bibliographies, macro packages, CSL
const TEXT_EXTENSIONS = ['.tex', '.bib', '.sty', '.csl', '.ltx']
// Images Word stores that LaTeX cannot show
const NON_LATEX_IMAGES = /\.(emf|wmf|tiff?|bmp|svg)$/i

export const NOT_CONFIGURED =
  'Word import and export need pandoc, which this server does not have: the admin adds the pandoc ' +
  'container and sets PANDOC_URL (see "Word files" in the README of overleaf-mcp).'

export class Pandoc {
  constructor(url, { timeoutMs = 120_000, fetchImpl = fetch } = {}) {
    this.url = url ? url.replace(/\/+$/, '') : null
    this.timeoutMs = timeoutMs
    this.fetch = fetchImpl
  }

  get enabled() {
    return Boolean(this.url)
  }

  /** One conversion; returns { output, base64, messages }. */
  async convert(request) {
    if (!this.url) throw new OverleafError(NOT_CONFIGURED)
    let res
    try {
      res = await this.fetch(`${this.url}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (err) {
      throw new OverleafError(`pandoc at ${this.url} cannot be reached (${err.cause?.code || err.name}). Is the pandoc container running?`)
    }
    const body = await res.text()
    let json
    try {
      json = JSON.parse(body)
    } catch {
      throw new OverleafError(`pandoc answered HTTP ${res.status}: ${body.slice(0, 300)}`)
    }
    if (json.error || !res.ok) {
      throw new OverleafError(`pandoc could not convert: ${String(json.error || body).slice(0, 500)}`)
    }
    return { output: json.output, base64: Boolean(json.base64), messages: json.messages || [] }
  }

  async version() {
    if (!this.url) return null
    const res = await this.fetch(`${this.url}/version`, {
      headers: { Accept: 'text/plain' },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.text()).trim().replace(/^"|"$/g, '')
  }
}

const b64 = value => Buffer.from(value).toString('base64')

/** What pandoc said, without the notes that only say a package was not read. */
export function summariseMessages(messages) {
  const warnings = []
  const skipped = new Map()
  for (const { message, verbosity } of messages || []) {
    if (/^Could not load include file .*\.(sty|cls|def|cfg|clo)\b/.test(message)) continue
    if (/^Loaded /.test(message)) continue
    const skip = /^Skipped '([^']*)'/.exec(message)
    if (skip) {
      const command = skip[1].match(/^\\[A-Za-z@]+\*?|^\\begin\{[^}]*\}|^./)?.[0] || skip[1]
      skipped.set(command, (skipped.get(command) || 0) + 1)
      continue
    }
    if (verbosity === 'WARNING' || verbosity === 'ERROR') warnings.push(message)
  }
  const out = {}
  if (warnings.length) out.warnings = warnings.slice(0, 30)
  if (skipped.size) {
    out.skippedLatex = [...skipped].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([c, n]) => (n > 1 ? `${c} (${n}x)` : c))
  }
  return out
}

/** The .docx as ZIP entries; refuses files that are not Word documents. */
export function openDocx(buffer) {
  let entries
  try {
    entries = readZip(buffer)
  } catch (err) {
    if (err instanceof ZipError) throw new OverleafError('This is not a Word file (.docx). Old .doc files must be saved as .docx in Word first.')
    throw err
  }
  if (!entries.some(e => e.name === 'word/document.xml')) {
    throw new OverleafError('This ZIP file is not a Word document (word/document.xml is missing)')
  }
  return entries
}

/** Number of comments in a .docx. */
export function countComments(entries) {
  const comments = entries.find(e => e.name === 'word/comments.xml')
  if (!comments) return 0
  return (comments.read().toString('utf8').match(/<w:comment\b/g) || []).length
}

/** Number of tracked insertions and deletions in a .docx. */
export function countTrackedChanges(entries) {
  const doc = entries.find(e => e.name === 'word/document.xml')
  return (doc.read().toString('utf8').match(/<w:(ins|del)\b/g) || []).length
}

// -----------------------------------------------------------------------
// Import: .docx to LaTeX
// -----------------------------------------------------------------------

/**
 * Convert a .docx to LaTeX for a project.
 *
 * texPath is where the .tex goes; the images go to <name>-media/ and the
 * references Word's Zotero or Mendeley citations carry to <name>.bib, both
 * next to it. Paths in LaTeX are relative to the project's root, so the
 * .tex points at them with their full project paths.
 *
 * Returns { tex, bib, media: [{ path, buffer }], messages, notes }.
 */
export async function docxToLatex(pandoc, docx, { texPath, bodyOnly = false, trackChanges = 'accept' }) {
  const entries = openDocx(docx)
  const stem = texPath.replace(/\.tex$/i, '')
  const mediaDir = `${stem}-media`
  const result = await pandoc.convert({
    text: b64(docx),
    from: 'docx+citations',
    to: 'latex',
    standalone: !bodyOnly,
    // Otherwise pandoc's template turns LaTeX's own numbering off
    'number-sections': true,
    wrap: 'none',
    'cite-method': 'natbib',
    'track-changes': trackChanges,
    variables: { bibliography: stem },
  })
  let tex = result.output
  const notes = []

  let bib = null
  if (/\\cite[pt]?\*?(\[[^\]]*\])*\{/.test(tex)) {
    const refs = await pandoc.convert({ text: b64(docx), from: 'docx+citations', to: 'bibtex', standalone: true })
    bib = refs.output.trim() ? refs.output : null
  }
  // The template names the .bib whether or not there are citations
  if (!bib) tex = tex.split('\n').filter(line => line !== `\\bibliography{${stem}}`).join('\n')
  tex = unnumberHeadings(tex)

  const media = []
  const byName = new Map(entries.filter(e => e.name.startsWith('word/')).map(e => [e.name.slice('word/'.length), e]))
  const missing = []
  const unusable = []
  tex = tex.replace(/(\\includegraphics\s*(?:\[[^\]]*\])?\s*\{)([^}]*)\}/g, (all, head, ref) => {
    const entry = byName.get(ref)
    if (!entry) {
      missing.push(ref)
      return all
    }
    const name = ref.replace(/^media\//, '')
    const path = `${mediaDir}/${name}`
    if (!media.some(m => m.path === path)) media.push({ path, buffer: entry.read() })
    if (NON_LATEX_IMAGES.test(name)) unusable.push(path)
    return `${head}${path}}`
  })
  if (missing.length) notes.push(`Images not found in the Word file: ${missing.join(', ')}`)
  if (unusable.length) {
    notes.push(
      `LaTeX cannot show these images (Word drawing or TIFF/BMP/SVG format); replace them with PNG or PDF: ${unusable.join(', ')}`
    )
  }
  const comments = countComments(entries)
  if (comments) notes.push(`The Word file has ${comments} comment(s), which are not part of the LaTeX; read_docx shows them.`)
  return { tex, bib, media, messages: summariseMessages(result.messages), notes }
}

/**
 * Headings that carry their number as text (a Word file exported with
 * numbered headings, or numbered by hand) lose it: LaTeX numbers them
 * itself. Only when every heading starts with a number.
 */
export function unnumberHeadings(tex) {
  const heading = /(\\(?:sub){0,2}section\*?\{)(\d+(?:\.\d+)*\.?)\s+/g
  const all = tex.match(/\\(?:sub){0,2}section\*?\{/g) || []
  const numbered = tex.match(heading) || []
  if (all.length < 2 || numbered.length !== all.length) return tex
  return tex.replace(heading, '$1')
}

/** The .docx as Markdown or LaTeX text, by default with Word's tracked changes and comments marked. */
export async function readDocxText(pandoc, docx, { format = 'markdown', trackChanges = 'all' }) {
  const entries = openDocx(docx)
  const result = await pandoc.convert({
    text: b64(docx),
    from: 'docx+citations',
    to: format === 'latex' ? 'latex' : 'markdown',
    wrap: 'none',
    'track-changes': trackChanges,
    ...(format === 'latex' ? { 'cite-method': 'natbib' } : {}),
  })
  return {
    text: result.output,
    comments: countComments(entries),
    trackedChanges: countTrackedChanges(entries),
    messages: summariseMessages(result.messages),
  }
}

// -----------------------------------------------------------------------
// Export: project to .docx
// -----------------------------------------------------------------------

/** Folders from \graphicspath{{figures/}{img/}} in the texts. */
export function graphicsPaths(texts) {
  const dirs = []
  for (const text of texts) {
    for (const m of text.matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\})+)\s*\}/g)) {
      for (const d of m[1].matchAll(/\{([^{}]*)\}/g)) {
        const dir = d[1].trim().replace(/^\.\//, '')
        if (dir && !dirs.includes(dir)) dirs.push(dir.endsWith('/') ? dir : `${dir}/`)
      }
    }
  }
  return dirs
}

/**
 * Point every \includegraphics at the file in the project it means, with
 * its extension, as LaTeX would find it (also through \graphicspath).
 * PDF figures become the PNG that pdfFigure(path) names for them.
 * Returns { texts: Map, images: Set of project paths, missing: [] }.
 */
export function resolveGraphics(texts, available, pdfFigure = path => `${path}.png`) {
  const dirs = ['', ...graphicsPaths([...texts.values()])]
  const images = new Set()
  const missing = []
  const out = new Map()
  for (const [path, text] of texts) {
    out.set(
      path,
      text.replace(/(\\includegraphics\*?\s*(?:\[[^\]]*\])?\s*\{)([^}]*)\}/g, (all, head, raw) => {
        const name = raw.trim().replace(/^"|"$/g, '')
        // Inside a macro definition: \includegraphics{#1}
        if (name.includes('#')) return all
        for (const dir of dirs) {
          for (const ext of GRAPHICS_EXTENSIONS) {
            const candidate = normalisePath(dir + name + ext)
            if (!available.has(candidate)) continue
            if (/\.pdf$/i.test(candidate)) {
              images.add(candidate)
              return `${head}${pdfFigure(candidate)}}`
            }
            if (IMAGE_EXTENSIONS.includes(candidate.slice(candidate.lastIndexOf('.')).toLowerCase())) {
              images.add(candidate)
              return `${head}${candidate}}`
            }
          }
        }
        if (!missing.includes(name)) missing.push(name)
        return all
      })
    )
  }
  return { texts: out, images, missing }
}

/**
 * acmart and others take the abstract before \begin{document}, where pandoc
 * ignores everything but title and authors: move it into the document.
 */
export function abstractIntoDocument(text) {
  const begin = text.search(/\\begin\s*\{document\}/)
  if (begin === -1) return text
  const preamble = text.slice(0, begin)
  const m = /\\begin\s*\{abstract\}[\s\S]*?\\end\s*\{abstract\}/.exec(preamble)
  if (!m) return text
  const rest = text.slice(begin).replace(/\\begin\s*\{document\}/, all => `${all}\n${m[0]}\n`)
  return preamble.slice(0, m.index) + preamble.slice(m.index + m[0].length) + rest
}

/**
 * The project as a .docx. Returns { buffer, messages, notes }.
 * Options: rootPath, numberSections, cslPath, referenceDocPath.
 */
export async function projectToDocx(pandoc, overleaf, project, { rootPath, numberSections = false, cslPath, referenceDocPath } = {}) {
  if (!pandoc.enabled) throw new OverleafError(NOT_CONFIGURED)
  const projectId = project._id.toString()
  const entries = overleaf.tree(project)
  const root = rootPath ? normalisePath(rootPath) : overleaf.rootDocPath(project)
  if (!root) throw new OverleafError('No main file: set the main document in Overleaf or pass root_file')
  const rootEntry = entries.find(e => e.type === 'doc' && e.path === root)
  if (!rootEntry) throw new OverleafError(`Main file not found: ${root}`)
  const findFile = path => {
    const entry = entries.find(e => (e.type === 'doc' || e.type === 'file') && e.path === normalisePath(path))
    if (!entry) throw new OverleafError(`File not found: ${path}`)
    return entry
  }
  const extras = [cslPath, referenceDocPath].filter(Boolean).map(findFile)

  // Text: documents are read one after another (see buildCompileRequest)
  const texts = new Map()
  const textFiles = new Map()
  const isText = path => TEXT_EXTENSIONS.some(ext => path.toLowerCase().endsWith(ext))
  for (const entry of entries) {
    if (entry.type === 'doc') texts.set(entry.path, await overleaf.getDocText(projectId, entry.id))
    else if (entry.type === 'file' && isText(entry.path)) textFiles.set(entry.path, entry)
  }
  for (const [path, entry] of textFiles) {
    const buffer = await overleaf.getFileBuffer(project, entry)
    if (/\.tex$/i.test(path)) texts.set(path, buffer.toString('utf8'))
    else textFiles.set(path, buffer)
  }

  const available = new Set(entries.filter(e => e.type === 'file' || e.type === 'doc').map(e => e.path))
  const resolved = resolveGraphics(texts, available)
  const files = {}
  let total = 0
  const add = (path, buffer) => {
    total += buffer.length
    if (total > MAX_EXPORT_BYTES) throw new OverleafError('The project is too large to convert (more than 100 MB of text and images)')
    files[path] = buffer.toString('base64')
  }
  for (const [path, text] of resolved.texts) add(path, Buffer.from(text, 'utf8'))
  for (const [path, buffer] of textFiles) if (Buffer.isBuffer(buffer)) add(path, buffer)
  for (const entry of extras) if (!files[entry.path]) add(entry.path, await overleaf.readEntry(project, entry))

  const notes = []
  const tooLarge = []
  const failed = []
  let pdfCount = 0
  for (const path of resolved.images) {
    const entry = entries.find(e => e.path === path)
    if (entry.type !== 'file') continue
    const buffer = await overleaf.getFileBuffer(project, entry)
    if (buffer.length > MAX_IMAGE_BYTES) {
      tooLarge.push(path)
      continue
    }
    if (!/\.pdf$/i.test(path)) {
      add(path, buffer)
      continue
    }
    if (++pdfCount > MAX_PDF_FIGURES) {
      tooLarge.push(path)
      continue
    }
    // Word cannot show PDF figures: the first page as PNG instead
    let pdf
    try {
      pdf = await openPdf(buffer)
      const page = await renderPage(pdf, 1, PDF_FIGURE_DPI)
      add(`${path}.png`, Buffer.from(page.data, 'base64'))
    } catch (err) {
      if (err instanceof OverleafError) throw err
      failed.push(path)
    } finally {
      if (pdf) await closePdf(pdf).catch(() => {})
    }
  }
  if (resolved.missing.length) notes.push(`Images not found or in a format Word cannot show (EPS, SVG): ${resolved.missing.join(', ')}`)
  if (tooLarge.length) notes.push(`Images left out because they are too large or too many: ${tooLarge.join(', ')}`)
  if (failed.length) notes.push(`PDF figures that could not be turned into pictures: ${failed.join(', ')}`)

  const request = {
    text: abstractIntoDocument(resolved.texts.get(root)),
    from: 'latex',
    to: 'docx',
    standalone: true,
    citeproc: true,
    'number-sections': Boolean(numberSections),
    files,
  }
  if (cslPath) request.csl = normalisePath(cslPath)
  if (referenceDocPath) request['reference-doc'] = normalisePath(referenceDocPath)
  const result = await pandoc.convert(request)
  return { buffer: Buffer.from(result.output, result.base64 ? 'base64' : 'utf8'), messages: summariseMessages(result.messages), notes, root }
}
