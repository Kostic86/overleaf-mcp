// MCP tool that checks LaTeX sources without compiling.

import { z } from 'zod'
import { OverleafError, normalisePath } from './overleaf.js'
import { handle, projectArg, text } from './tools.js'
import { isLatexPath } from './latexText.js'
import { RULES, lintLatex } from './latexLint.js'
import { readDocs } from './referenceTools.js'

const MAX_PLACES = 25

/** Findings grouped by rule, long lists shortened. */
export function lintReport(findings) {
  const byRule = new Map()
  for (const f of findings) {
    if (!byRule.has(f.rule)) byRule.set(f.rule, [])
    byRule.get(f.rule).push(`${f.file}:${f.line}${f.detail ? `: ${f.detail}` : ''}`)
  }
  return [...byRule].map(([rule, places]) => ({
    rule,
    severity: RULES[rule][0],
    problem: RULES[rule][1],
    count: places.length,
    places: places.slice(0, MAX_PLACES),
    more: places.length > MAX_PLACES ? places.length - MAX_PLACES : undefined,
  }))
}

export async function lintProject(overleaf, project, options = {}) {
  const files = await readDocs(overleaf, project, (p, type) => type === 'doc' && isLatexPath(p))
  const paths = overleaf.tree(project).filter(e => e.type !== 'folder').map(e => e.path)
  return { files, findings: lintLatex(files, { paths, mainPath: overleaf.rootDocPath(project), ...options }) }
}

export function registerLintTools(server, overleaf) {
  server.registerTool(
    'lint_latex',
    {
      title: 'Lint LaTeX',
      description:
        'Check the LaTeX sources for common mistakes without compiling, with file and line: references without label, ' +
        'missing files, unbalanced environments, braces and math, obsolete commands, and typography (quotes, ' +
        'non-breaking spaces, dashes, dots). Faster than compile and finds slips LaTeX does not report. Findings of ' +
        'severity "style" are suggestions; do not change them all without asking.',
      inputSchema: {
        project: projectArg,
        path: z.string().optional().describe('Report only this file (labels of the whole project still count)'),
        severity: z.enum(['error', 'warning', 'style']).optional().describe('Least severe level to report. Default: style (everything)'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, path, severity }) => {
      const project = await overleaf.getProject(ref)
      const only = path ? normalisePath(path) : null
      const { findings, files } = await lintProject(overleaf, project, { only, severity })
      if (only && !files.some(f => f.path === only)) throw new OverleafError(`No LaTeX document at ${only}`)
      return text(findings.length ? lintReport(findings) : `No problems found in ${only || `${files.length} LaTeX file(s)`}`)
    })
  )
}
