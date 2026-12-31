// latexdiff: a LaTeX document that shows the changes between two versions
// of a project, marked up (added text in blue, deleted text struck out in
// red), for reviewers. latexdiff is a Perl script and runs in this
// container; the result is compiled by Overleaf's compile service like the
// project itself, so it has the same TeX Live, packages and images.

import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// Files latexdiff reads: the documents, and what they \input. Other files
// (images, .bib, classes) go to the compile as they are.
const TEXT_FOR_LATEXDIFF = /\.(tex|ltx|latex)$/i

// Files worth sending to the compile when they only exist in the old
// version: a deleted figure still appears, struck out, in the changes.
export const BINARY_EXTENSIONS = /\.(png|jpe?g|gif|pdf|eps|svg|tiff?|bmp)$/i

export const STYLES = {
  // Added text blue and wavy underlined, deleted text red and struck out
  underline: ['--type=UNDERLINE'],
  // Colours only, without underlining: works with more packages
  color: ['--type=CFONT'],
  // Colours plus a bar in the margin next to every change
  changebar: ['--type=CCHANGEBAR'],
}

// When latexdiff's result does not compile, the second try marks changed
// formulas as a whole and leaves figures unmarked, which compiles in far
// more documents
const SAFER = ['--math-markup=whole', '--graphics-markup=none']

export class LatexdiffError extends Error {}

/** A path inside the work folder, or an error for anything that would leave it. */
function safeJoin(base, path) {
  const parts = String(path).split('/')
  if (!path || path.startsWith('/') || parts.some(p => p === '..' || p === '')) {
    throw new LatexdiffError(`Unexpected file path: ${path}`)
  }
  return join(base, ...parts)
}

export function latexdiffArgs({ style = 'underline', safer = false } = {}) {
  if (!STYLES[style]) throw new LatexdiffError(`Unknown style: ${style}`)
  return ['--flatten', '--encoding=utf8', ...STYLES[style], ...(safer ? SAFER : [])]
}

/**
 * Run latexdiff on two sets of files: oldFiles and newFiles map project
 * paths to text, mainPath is the main document (in both). Returns
 * { tex, warnings }.
 *
 * latexdiff resolves \input relative to the main document's folder; LaTeX on
 * Overleaf resolves it relative to the project's top folder. So the main
 * document is handed to latexdiff from the top folder, and the result
 * belongs there too.
 */
export async function runLatexdiff({ command = 'latexdiff', oldFiles, newFiles, mainPath, style, safer, timeoutMs = 120000 }) {
  if (!oldFiles.has(mainPath)) throw new LatexdiffError(`${mainPath} did not exist in the older version`)
  if (!newFiles.has(mainPath)) throw new LatexdiffError(`${mainPath} does not exist in the newer version`)
  const work = await mkdtemp(join(tmpdir(), 'latexdiff-'))
  try {
    const mains = {}
    for (const [side, files] of [['old', oldFiles], ['new', newFiles]]) {
      const base = join(work, side)
      await mkdir(base)
      for (const [path, content] of files) {
        if (!TEXT_FOR_LATEXDIFF.test(path)) continue
        const target = safeJoin(base, path)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, content)
      }
      mains[side] = join(base, '.latexdiff-main.tex')
      await writeFile(mains[side], files.get(mainPath))
    }
    const args = [...latexdiffArgs({ style, safer }), '--label=older version', '--label=newer version', mains.old, mains.new]
    const { stdout, stderr } = await new Promise((resolve, reject) => {
      execFile(command, args, { cwd: work, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
        if (err) {
          if (err.code === 'ENOENT') {
            return reject(new LatexdiffError('latexdiff is not installed in the MCP container; the current overleaf-mcp image has it'))
          }
          if (err.killed) return reject(new LatexdiffError(`latexdiff took longer than ${Math.round(timeoutMs / 1000)} s and was stopped`))
          return reject(new LatexdiffError(`latexdiff failed: ${lastLines(stderr || err.message, 8)}`))
        }
        resolve({ stdout, stderr })
      })
    })
    if (!stdout.trim()) throw new LatexdiffError(`latexdiff produced nothing: ${lastLines(stderr, 8)}`)
    return { tex: stdout, warnings: latexdiffWarnings(stderr, work) }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

function lastLines(text, n) {
  return String(text).trim().split('\n').slice(-n).join('\n')
}

/** latexdiff's warnings worth passing on, without the work folder's path. */
export function latexdiffWarnings(stderr, work = '') {
  const seen = new Set()
  for (const raw of String(stderr).split('\n')) {
    const line = (work ? raw.split(work + '/').join('') : raw)
      .replace(/\b(old|new)\/\.latexdiff-main\.tex\b/g, 'main document')
      .replace(/(^|[\s|])(old|new)\/(\S+)/g, (_, before, side, path) => {
        const dot = path.endsWith('.') ? '.' : ''
        return `${before}${dot ? path.slice(0, -1) : path} (${side === 'old' ? 'older' : 'newer'} version)${dot}`
      })
      .trim()
    if (!/^WARNING/i.test(line)) continue
    // Not having the listings package at hand only switches off a detail
    if (/listings package not detected/.test(line)) continue
    seen.add(line)
  }
  return [...seen]
}

/** How many places latexdiff marked in the text: { added, deleted }. */
export function countChanges(tex) {
  // The preamble defines the commands, which is no change
  const start = tex.indexOf('\\begin{document}')
  const body = start === -1 ? tex : tex.slice(start)
  const count = re => (body.match(re) || []).length
  return { added: count(/\\DIFaddbegin\b/g), deleted: count(/\\DIFdelbegin\b/g) }
}
