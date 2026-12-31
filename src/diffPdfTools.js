// MCP tool create_diff_pdf: a PDF that marks the changes between two
// versions of a project (latexdiff), for reviewers and co-authors.

import { z } from 'zod'
import { OverleafError, normalisePath } from './overleaf.js'
import { handle, makeDownloadLink, projectArg, text } from './tools.js'
import { summariseLog } from './latexlog.js'
import { BINARY_EXTENSIONS, LatexdiffError, STYLES, countChanges, runLatexdiff } from './latexdiff.js'

// The marked-up document, next to the project's files in the compile
export const DIFF_FILE = 'latexdiff-changes.tex'
// The compile service's folder for these compiles, apart from the normal
// compile of the project (a "user" folder no real user has)
export const DIFF_COMPILE_DIR = '00000000000000000000d1ff'

const TEXT_FILE = /\.(tex|ltx|latex)$/i

const versionArg = z
  .union([z.number().int().min(0), z.string().min(1)])

function needsUlem(style) {
  return style === 'underline'
}

export function diffStoreKey(projectId) {
  return `${projectId}:diff`
}

/**
 * A version from a number, "v12", "12", or the name of a label
 * (case does not matter; the newest of several with the same name).
 */
export function resolveVersion(value, labels) {
  if (typeof value === 'number') return { version: value, description: `v${value}` }
  const trimmed = value.trim()
  const number = /^v?(\d+)$/i.exec(trimmed)
  if (number) return { version: Number(number[1]), description: `v${number[1]}` }
  const matches = labels
    .filter(l => String(l.comment).trim().toLowerCase() === trimmed.toLowerCase())
    .sort((a, b) => b.version - a.version)
  if (!matches.length) {
    const names = [...new Set(labels.map(l => `"${l.comment}"`))]
    throw new OverleafError(
      `No version is labelled "${trimmed}". ` +
        (names.length ? `Labels in this project: ${names.join(', ')}` : 'This project has no labels; use a version number from list_history')
    )
  }
  return { version: matches[0].version, description: `v${matches[0].version} (label "${matches[0].comment}")` }
}

/** Text of the .tex files of one side: Map path → text. */
async function texFiles(overleaf, project, entries) {
  const files = new Map()
  for (const entry of entries) {
    if (!TEXT_FILE.test(entry.path)) continue
    if (typeof entry.content === 'string') files.set(entry.path, entry.content)
    else if (entry.hash) files.set(entry.path, (await overleaf.getHistoryBlob(project, entry.hash, entry.path)).toString('utf8'))
  }
  return files
}

/** Compile resources for snapshot entries: text inline, other files from the filestore. */
async function snapshotResources(overleaf, project, entries) {
  const resources = []
  for (const entry of entries) {
    if (typeof entry.content === 'string') resources.push({ path: entry.path, content: entry.content })
    else resources.push({ path: entry.path, url: await overleaf.blobUrl(project, entry.hash) })
  }
  return resources
}

/**
 * The resources of the compile: the newer version's files, images that only
 * the older version has (a deleted figure is still shown, struck out), and
 * the marked-up document.
 */
export async function diffResources(overleaf, project, { newResources, oldEntries, tex }) {
  const newPaths = new Set(newResources.map(r => r.path))
  const resources = newResources.filter(r => r.path !== DIFF_FILE)
  for (const entry of oldEntries) {
    if (newPaths.has(entry.path) || !entry.hash || !BINARY_EXTENSIONS.test(entry.path)) continue
    try {
      resources.push({ path: entry.path, url: await overleaf.blobUrl(project, entry.hash) })
    } catch {
      // Without it the compile shows a missing image, not an error of the tool
    }
  }
  resources.push({ path: DIFF_FILE, content: tex })
  return resources
}

export function registerDiffPdfTools(server, overleaf, config, compiles) {
  server.registerTool(
    'create_diff_pdf',
    {
      title: 'PDF with marked changes',
      description:
        'Make a PDF that shows what changed between two versions of the project, with latexdiff: added text ' +
        'in blue, deleted text struck out in red. For reviewers ("changes since the submitted version") and ' +
        'co-authors. Versions are numbers from list_history or names of labels (label_version); without to, ' +
        'compares with the current content. Follows \\input and \\include. Compiled like the project, apart ' +
        'from its normal PDF. Returns a download link valid for one hour, optionally also saves the PDF in the project.',
      inputSchema: {
        project: projectArg,
        from: versionArg.describe('Older version: number from list_history (e.g. 12) or label name (e.g. "Submitted")'),
        to: versionArg.optional().describe('Newer version, same forms. Default: the current content'),
        style: z
          .enum(Object.keys(STYLES))
          .optional()
          .describe(
            'underline (default): added blue and underlined, deleted red and struck out; ' +
              'color: colours only, compiles with more packages; changebar: colours and a bar in the margin'
          ),
        root_file: z.string().optional().describe("Main .tex file, if not the project's main document"),
        compiler: z.enum(['pdflatex', 'latex', 'xelatex', 'lualatex']).optional(),
        save_as: z
          .string()
          .optional()
          .describe('Also save the PDF in the project under this path, e.g. "changes.pdf" (needs write access)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    handle(async ({ project: ref, from, to, style = 'underline', root_file, compiler, save_as }) => {
      if (save_as !== undefined && !/\.pdf$/i.test(save_as)) throw new OverleafError('save_as must end in .pdf')
      const project = await overleaf.getProject(ref, { write: save_as !== undefined })
      const projectId = project._id.toString()
      await overleaf.flushHistory(projectId)
      const labels = await overleaf.getHistoryLabels(projectId)
      const older = resolveVersion(from, labels)
      const newer = to === undefined ? null : resolveVersion(to, labels)

      const oldEntries = await overleaf.getSnapshot(project, older.version)
      let newResources
      let newEntries
      let mainPath
      let options
      if (!newer) {
        const built = await overleaf.buildCompileRequest(project, { rootPath: root_file, compiler })
        newResources = built.request.compile.resources
        mainPath = built.rootResourcePath
        options = built.request.compile.options
      } else {
        mainPath = root_file ? normalisePath(root_file) : overleaf.rootDocPath(project)
        if (!mainPath) throw new OverleafError('No main file: set the main document in Overleaf or pass root_file')
        newEntries = await overleaf.getSnapshot(project, newer.version)
        newResources = await snapshotResources(overleaf, project, newEntries)
        options = overleaf.compileOptions(project, { compiler })
      }
      if (!oldEntries.some(e => e.path === mainPath)) {
        throw new OverleafError(`${mainPath} did not exist at ${older.description}; pass root_file if the main file had another name`)
      }
      if (!newResources.some(r => r.path === mainPath)) {
        throw new OverleafError(`${mainPath} does not exist in ${newer ? newer.description : 'the current content'}`)
      }

      const oldFiles = await texFiles(overleaf, project, oldEntries)
      // A version's unchanged files come as blobs, not as text
      const newFiles = await texFiles(overleaf, project, newEntries || newResources.filter(r => typeof r.content === 'string'))

      const attempt = async (safer, usedStyle = style) => {
        let diff
        try {
          diff = await runLatexdiff({ command: config.latexdiffCommand, oldFiles, newFiles, mainPath, style: usedStyle, safer })
        } catch (err) {
          if (err instanceof LatexdiffError) throw new OverleafError(err.message)
          throw err
        }
        const resources = await diffResources(overleaf, project, { newResources, oldEntries, tex: diff.tex })
        const request = { compile: { options: { ...options, draft: false }, rootResourcePath: DIFF_FILE, resources } }
        const result = await overleaf.sendCompile(projectId, request, { dir: DIFF_COMPILE_DIR })
        return { diff, result, pdf: result.outputFiles.find(f => f.path === 'output.pdf') }
      }
      let run = await attempt(false)
      let saferRetry = false
      let usedStyle = style
      if (!run.pdf) {
        // Mostly changed formulas or figures that latexdiff marks in a way
        // LaTeX does not accept; marked as a whole they compile. Without the
        // ulem package (the small TeX Live of the standard Overleaf image)
        // underlining cannot work, colours do
        if (needsUlem(usedStyle) && /File `ulem\.sty' not found/.test(run.result.logText)) usedStyle = 'color'
        run = await attempt(true, usedStyle)
        saferRetry = true
      }
      const { diff, result, pdf } = run

      await compiles.set(diffStoreKey(projectId), {
        at: new Date().toISOString(),
        status: result.status,
        logText: result.logText,
        pdfUrlPath: pdf?.urlPath || null,
      })

      const changes = countChanges(diff.tex)
      const summary = summariseLog(result.logText)
      const output = {
        project: project.name,
        from: older.description,
        to: newer ? newer.description : 'current content',
        mainFile: mainPath,
        style: usedStyle,
        changes: { added: changes.added, deleted: changes.deleted },
        status: result.status,
      }
      if (!changes.added && !changes.deleted) output.note = 'latexdiff found no changes in the text between these versions'
      if (saferRetry && pdf) {
        output.note =
          'The first attempt did not compile; this PDF marks changed formulas as a whole and figures not at all' +
          (usedStyle !== style ? ', in colours only, as the TeX Live of this Overleaf has no ulem package for underlining' : '')
      }
      if (!pdf) {
        output.error = result.error || 'The marked-up document did not compile'
        output.errors = summary.errors
        if (usedStyle === 'underline') output.hint = 'Try style "color", which needs fewer packages'
        return text(output)
      }
      output.pdf = makeDownloadLink(config, projectId, 'diff', overleaf.userId) || 'available (set PUBLIC_URL for links)'
      if (save_as !== undefined) {
        const response = await overleaf.fetchOutput(pdf.urlPath)
        const buffer = Buffer.from(await response.arrayBuffer())
        const path = normalisePath(save_as)
        await overleaf.putContents(projectId, path, buffer)
        output.savedAs = path
      }
      if (summary.counts.errors) output.compileErrors = summary.counts.errors
      if (diff.warnings.length) output.latexdiffWarnings = diff.warnings.slice(0, 10)
      return text(output)
    })
  )
}
