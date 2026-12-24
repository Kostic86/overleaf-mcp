// Finds common mistakes in LaTeX source without compiling it: broken
// references, missing files, unbalanced environments and style slips, in
// the spirit of chktex. Prefers silence to false alarms.

import { groupEnd, isLatexPath, lineIndex, maskLatex } from './latexText.js'

/** Rules: severity and what is wrong. */
export const RULES = {
  'unclosed-environment': ['error', '\\begin and \\end do not match'],
  'unbalanced-braces': ['error', 'A brace is not closed or closed twice'],
  'unclosed-math': ['error', 'Math ($ … $, \\( … \\) or \\[ … \\]) is not closed before the paragraph ends'],
  'undefined-reference': ['error', 'No \\label with this name in the project'],
  'duplicate-label': ['error', 'The same \\label is set more than once'],
  'missing-file': ['error', 'The included file is not in the project'],
  'label-before-caption': ['warning', '\\label before \\caption: the reference shows the section number instead of the figure or table number'],
  'obsolete-command': ['warning', 'Obsolete command or environment'],
  'obsolete-package': ['warning', 'Obsolete package'],
  'display-dollars': ['warning', '$$ … $$ is plain TeX with wrong spacing; use \\[ … \\]'],
  'math-function': ['warning', 'Function name set as a product of variables; use the command, e.g. \\sin'],
  'straight-quotes': ['warning', "Straight quotes; use ``…'' or \\enquote{…}"],
  'missing-tie': ['style', 'A line break may separate the reference from its word; use ~'],
  'ellipsis': ['style', '... has wrong spacing; use \\dots'],
  'number-range': ['style', 'Ranges take an en dash: 3--5'],
  'space-before-punctuation': ['style', 'Space before punctuation or \\footnote'],
  'abbreviation-space': ['style', 'Abbreviation needs a thin space or a normal space after the dot'],
}
const SEVERITIES = ['error', 'warning', 'style']

const MATH_ENVIRONMENTS = new Set(
  'equation align gather multline flalign alignat eqnarray math displaymath dmath'.split(' ').flatMap(n => [n, `${n}*`])
)
// Capitalised words before \ref that are not names like "Figure"
const SENTENCE_STARTS = new Set(
  'See In From By And The Of To With As Cf Using Then Siehe Vgl Aus Nach Mit Und Laut Wie Zu Gemäß'.split(' ')
)
const FLOATS = /^(figure|table|wrapfigure|wraptable|sidewaysfigure|sidewaystable|subfigure|subtable)\*?$/
const DRAWINGS = /^(tikzpicture|tikzcd|pgfpicture|axis|forest|circuitikz|algorithmic|algorithm2e|tabbing)$/
const OBSOLETE_COMMANDS = {
  bf: '\\textbf{…} or \\bfseries', it: '\\textit{…} or \\itshape', rm: '\\textrm{…} or \\rmfamily',
  sf: '\\textsf{…} or \\sffamily', tt: '\\texttt{…} or \\ttfamily', sc: '\\textsc{…} or \\scshape',
  sl: '\\textsl{…} or \\slshape', centerline: '\\centering', over: '\\frac{…}{…}',
}
const OBSOLETE_PACKAGES = {
  a4wide: 'geometry', epsfig: 'graphicx', subfigure: 'subcaption', subfig: 'subcaption', times: 'newtxtext',
  psfig: 'graphicx', doublespace: 'setspace', fancyheadings: 'fancyhdr', scrpage: 'scrlayer-scrpage', scrpage2: 'scrlayer-scrpage',
  t1enc: 'fontenc', umlaute: 'inputenc', caption2: 'caption', isolatin1: 'inputenc',
}
const MATH_FUNCTIONS =
  'arccos arcsin arctan cosh cos cot csc det dim exp gcd inf ker lim liminf limsup ln log max min sec sinh sin sup tanh tan'.split(' ')
const DEFINITIONS =
  /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:re)?newenvironment|DeclareMathOperator|(?:New|Renew|Provide|Declare)Document(?:Command|Environment)|newtheorem|newtcolorbox|tikzset|lstset|hypersetup|pgfplotsset|definecolor|captionsetup)(?![A-Za-z])\*?(?:\s*\\[A-Za-z@]+)?|\\[gex]?def\s*\\[A-Za-z@]+[^{\n]{0,200}/g
// Commands whose arguments are not text
const OPAQUE =
  /\\(?:url|path|href|nolinkurl|includegraphics|label|[A-Za-z]*ref|[A-Za-z]*[Cc]ite[A-Za-z]*|input|include|import|subimport|subfile|includepdf|usepackage|documentclass|begin|end|bibliography|bibliographystyle|addbibresource|graphicspath|pagestyle|thispagestyle|vspace|hspace|setlength|addtolength|setcounter|includestandalone|index|glossary|lstinputlisting|color|textcolor|colorbox|SI|si|qty|num|unit|numrange|qtyrange|ce|gls|glspl|Gls|acrshort|date|ExecuteBibliographyOptions|foreignlanguage|selectlanguage|geometry|rule|hyphenation|phantom|cmidrule|cline|multicolumn|multirow)(?![A-Za-z])\*?/g
const GRAPHICS = ['', '.pdf', '.png', '.jpg', '.jpeg', '.eps', '.mps', '.PDF', '.PNG', '.JPG', '.JPEG', '.EPS']

/**
 * files: [{ path, text }] of the LaTeX documents; paths: all file paths of
 * the project. Options: mainPath, only (report just this file), severity
 * (the least severe level to report). Returns findings sorted by severity:
 * [{ rule, severity, file, line, detail }].
 */
export function lintLatex(files, { paths = [], mainPath = null, only = null, severity = 'style' } = {}) {
  const docs = files.filter(f => isLatexPath(f.path)).map(prepare)
  const findings = []
  const report = (rule, doc, pos, detail) => {
    findings.push({ rule, severity: RULES[rule][0], file: doc.path, line: doc.lineAt(pos), detail })
  }
  const project = {
    paths: new Set([...paths, ...docs.map(d => d.path)]),
    mainDir: dirOf(mainPath || ''),
    // " is a shorthand character there ("a, "=, "`)
    german: docs.some(d => /\\(usepackage|RequirePackage)\s*\[[^\]]{0,300}(german|austrian|swissgerman)[^\]]{0,300}\]\s*\{babel\}|\\setdefaultlanguage(\[[^\]]{0,500}\])?\{german\}|\\documentclass\s*\[[^\]]{0,300}german/.test(d.masked)),
    // French sets a space before ; : ! ?
    french: docs.some(d => /\[[^\]]{0,300}(french|francais)[^\]]{0,300}\]\s*\{babel\}/.test(d.masked)),
    activeQuotes: docs.some(d => /\\Make(Outer|Inner|Auto)?Quote|\\useshorthands/.test(d.masked)),
  }
  for (const doc of docs) {
    checkStructure(doc, report)
    checkFiles(doc, project, report)
    checkStyle(doc, project, report)
  }
  // After all files, because any of them may set \graphicspath
  for (const doc of docs) doc.checkGraphics()
  checkLabels(docs, report)
  const least = SEVERITIES.indexOf(severity)
  return findings
    .filter(f => (!only || f.file === only) && SEVERITIES.indexOf(f.severity) <= least)
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line)
}

function dirOf(path) {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
}

/** Replace [from, to) with spaces, keeping line breaks. */
function blankOut(text, ranges) {
  const chars = text.split('')
  for (const [from, to] of ranges) for (let i = from; i < to; i++) if (chars[i] !== '\n') chars[i] = ' '
  return chars.join('')
}

/** End of the [..], (..) and {..} arguments that follow pos on the same paragraph. */
function argumentsEnd(text, pos, max = 9) {
  let end = pos
  for (let n = 0; n < max; n++) {
    let start = end
    while (text[start] === ' ' || text[start] === '\t') start++
    const open = text[start]
    if (open !== '{' && open !== '[') break
    const close = groupEnd(text, start)
    if (close === -1) break
    end = close
  }
  return end
}

function rangesOf(text, regex, max) {
  const ranges = []
  regex.lastIndex = 0
  let m
  while ((m = regex.exec(text))) {
    const end = argumentsEnd(text, regex.lastIndex, max)
    ranges.push([m.index, end])
    regex.lastIndex = Math.max(end, regex.lastIndex)
  }
  return ranges
}

/** The views of a file that the checks work on; all have the same length. */
function prepare({ path, text }) {
  const masked = maskLatex(text)
  // Own definitions may hold half an environment or "#1"
  const code = blankOut(masked, rangesOf(masked, DEFINITIONS))
  const { math, unclosed, displayDollars } = findMath(code, text)
  const mathRanges = []
  for (let i = 0; i < math.length; i++) {
    if (!math[i]) continue
    const start = i
    while (i < math.length && math[i]) i++
    mathRanges.push([start, i])
  }
  // Prose: the body without math, drawings, arguments and command names
  const body = /\\begin\s*\{document\}/.exec(code)
  const noPreamble = body ? blankOut(code, [[0, body.index]]) : code
  const noMath = blankOut(noPreamble, mathRanges)
  const environments = findEnvironments(code)
  const drawings = environments.found.filter(e => DRAWINGS.test(e.name)).map(e => [e.start, e.end])
  const sentences = blankOut(noMath, drawings)
  const prose = blankOut(sentences, [
    ...rangesOf(sentences, OPAQUE, 3),
    ...[...sentences.matchAll(/\\(?:[A-Za-z@]+\*?|.)/g)].map(m => [m.index, m.index + m[0].length]),
  ])
  return { path, text, masked, code, math, unclosed, displayDollars, environments, sentences, prose, lineAt: lineIndex(text) }
}

/** Which characters are math: Uint8Array, plus where math stays open. */
function findMath(text, source) {
  const math = new Uint8Array(text.length)
  const unclosed = []
  const displayDollars = []
  const token = /\\begin\s*\{([^}]{0,500})\}|\\end\s*\{([^}]{0,500})\}|\\[()[\]]|\\(?:text|mbox|textrm|textit|textbf|textnormal|intertext|shortintertext|mathrm|mathit|mathsf|mathbf|mathtt|operatorname\*?|label|tag|hbox)\s*(?=\{)|\\.|\$\$?|\n[ \t]*\n/gs
  let open = null // { close, start, content }
  let m
  const finish = end => {
    math.fill(1, open.start, end)
    for (const [a, b] of open.texts) math.fill(0, a, b)
    open = null
  }
  while ((m = token.exec(text))) {
    const t = m[0]
    // The line break that ends a blank line may start another one
    if (t[0] === '\n') token.lastIndex--
    if (!open) {
      if (t === '$' || t === '$$') {
        open = { close: t, start: m.index, texts: [] }
        if (t === '$$') displayDollars.push(m.index)
      } else if (t === '\\(') open = { close: '\\)', start: m.index, texts: [] }
      // \\[2pt] is a line break with space: matched as "\\" before the "["
      else if (t === '\\[') open = { close: '\\]', start: m.index, texts: [] }
      else if (m[1] && MATH_ENVIRONMENTS.has(m[1])) open = { close: m[1], environment: true, start: m.index, texts: [] }
      continue
    }
    if (t[0] === '\n') {
      // A line with only a comment does not end the paragraph
      if (source.slice(m.index, m.index + t.length).trim()) continue
      unclosed.push(open.start)
      open = null
    } else if (open.environment ? m[2] === open.close : t === open.close) finish(token.lastIndex)
    else if (open.close === '$' && t === '$$') {
      // $a$$b$: the first $ closes
      finish(m.index + 1)
      token.lastIndex = m.index + 1
    } else if (/^\\[A-Za-z]/.test(t) && text[token.lastIndex] === '{') {
      const end = groupEnd(text, token.lastIndex)
      if (end !== -1) {
        open.texts.push([m.index, end])
        token.lastIndex = end
      }
    }
  }
  if (open) unclosed.push(open.start)
  return { math, unclosed, displayDollars }
}

/** Pairs of \\begin and \\end: [{ name, start, bodyStart, bodyEnd, end }], and the ones without partner. */
function findEnvironments(code) {
  const found = []
  const problems = []
  const stack = []
  const open = new Map()
  const count = (name, by) => open.set(name, (open.get(name) || 0) + by)
  for (const m of code.matchAll(/\\(begin|end)\s*\{([^}#\\]{0,500})\}/g)) {
    const name = m[2].trim()
    if (!name) continue
    if (m[1] === 'begin') {
      stack.push({ name, start: m.index, bodyStart: m.index + m[0].length })
      count(name, 1)
      continue
    }
    if (!open.get(name)) {
      problems.push([m.index, `\\end{${name}} without \\begin{${name}}`])
      continue
    }
    for (let e = stack.pop(); ; e = stack.pop()) {
      count(e.name, -1)
      if (e.name === name) {
        found.push({ ...e, bodyEnd: m.index, end: m.index + m[0].length })
        break
      }
      problems.push([e.start, `\\begin{${e.name}} is not closed before \\end{${name}}`])
    }
  }
  for (const e of stack) problems.push([e.start, `\\begin{${e.name}} is never closed`])
  return { found, problems }
}

// ---------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------

function checkStructure(doc, report) {
  const { code } = doc
  for (const [pos, detail] of doc.environments.problems) report('unclosed-environment', doc, pos, detail)

  const braces = []
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '\\') i++
    else if (code[i] === '{') braces.push(i)
    else if (code[i] === '}' && braces.pop() === undefined) {
      report('unbalanced-braces', doc, i, '} without {')
      break
    }
  }
  if (braces.length) report('unbalanced-braces', doc, braces.at(-1), '{ is never closed')
  for (const pos of doc.unclosed) report('unclosed-math', doc, pos, snippet(doc, pos))

  for (const e of doc.environments.found) {
    if (!FLOATS.test(e.name)) continue
    const body = code.slice(e.bodyStart, e.bodyEnd)
    const caption = body.search(/\\(sub)?caption(of)?(?![A-Za-z])/)
    const label = body.search(/\\label\s*\{/)
    if (label !== -1 && caption !== -1 && label < caption && !/\\begin\s*\{sub/.test(body)) {
      report('label-before-caption', doc, e.bodyStart + label, snippet(doc, e.bodyStart + label))
    }
  }
}

function checkLabels(docs, report) {
  const labels = new Map()
  const options = new Set()
  const patterns = new Map()
  let external = false
  for (const doc of docs) {
    // In the masked text: labels made by own commands count, as patterns
    for (const m of doc.masked.matchAll(/\\(?:label|ltx@label|newlabel|phantomlabel)\s*(?:\[[^\]]{0,500}\]\s*)?\{([^{}]{0,2000})\}|\blabel\s*=\s*\{?\s*([^\s,\]{}]+)/g)) {
      const name = (m[1] ?? m[2]).trim()
      if (!name) continue
      if (/[#\\]/.test(name)) {
        // Each hole costs time when matching; more than a few match anything
        if (name.split(/#|\\/).length > 5) external = true
        else patterns.set(name, new RegExp(`^${name.split(/#+\d|\\[A-Za-z]+\s*/).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`))
        continue
      }
      // Also nodes in drawings and list labels: known, but no duplicates
      if (m[1] === undefined) {
        options.add(name)
        continue
      }
      if (!labels.has(name)) labels.set(name, [])
      labels.get(name).push({ doc, pos: m.index })
    }
    external ||= /\\externaldocument/.test(doc.masked)
  }
  for (const [name, places] of labels) {
    if (places.length < 2) continue
    const [first, ...rest] = places
    for (const p of rest) report('duplicate-label', p.doc, p.pos, `${name}, first set at ${first.doc.path}:${first.doc.lineAt(first.pos)}`)
  }
  if (external || patterns.size > 200) return
  const checked = new Map()
  const known = name => {
    if (!checked.has(name)) checked.set(name, labels.has(name) || options.has(name) || [...patterns.values()].some(p => p.test(name)))
    return checked.get(name)
  }
  for (const doc of docs) {
    for (const m of doc.code.matchAll(/\\(ref|eqref|pageref|autoref|nameref|[vV]ref|vpageref|[cC]ref|labelcref|[cC]pageref|subref|[cC]refrange)\*?\s*\{([^{}]{0,2000})\}(?:\s*\{([^{}]{0,2000})\})?|\\hyperref\s*\[([^\]]{0,500})\]/g)) {
      const names = m[4] !== undefined ? [m[4]] : /range$/.test(m[1]) ? [m[2], m[3] || ''] : /c(page)?ref$/i.test(m[1]) ? m[2].split(',') : [m[2]]
      for (const name of names.map(n => n.trim())) {
        if (name && !/[#\\]/.test(name) && !known(name)) report('undefined-reference', doc, m.index, name)
      }
    }
  }
}

function checkFiles(doc, project, report) {
  const { code } = doc
  const dirs = [project.mainDir, '', dirOf(doc.path)]
  const exists = (name, extensions, extraDirs = []) =>
    [...dirs, ...extraDirs].some(dir => extensions.some(ext => project.paths.has(cleanPath(dir + name + ext))))
  const known = name => !name || /[#\\]/.test(name) || /^(https?:|\/|\|)/.test(name)

  for (const m of code.matchAll(/\\(input|include|subfile|subfileinclude)\s*\{([^{}]{0,2000})\}/g)) {
    const name = m[2].trim().replace(/^"|"$/g, '')
    if (known(name)) continue
    if (exists(name, ['', '.tex'])) continue
    // Files of the TeX distribution, e.g. \input{glyphtounicode}
    if (m[1] === 'input' && !name.includes('/') && !/\.tex$/.test(name) && doc.lineAt(m.index) < bodyLine(doc)) continue
    report('missing-file', doc, m.index, `${name}${/\.\w+$/.test(name) ? '' : '.tex'}`)
  }
  const graphicsDirs = []
  for (const m of doc.masked.matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\})+)\s*\}/g)) {
    for (const d of m[1].matchAll(/\{([^{}]{0,2000})\}/g)) {
      const dir = d[1].trim().replace(/\/?$/, '/')
      graphicsDirs.push(dir, project.mainDir + dir)
    }
  }
  if (graphicsDirs.length) project.graphicsDirs = [...(project.graphicsDirs || []), ...graphicsDirs]
  doc.checkGraphics = () => {
    for (const m of code.matchAll(/\\includegraphics\*?\s*(?:\[[^\]]{0,500}\]\s*)*\{([^{}]{0,2000})\}/g)) {
      const name = m[1].trim().replace(/^"|"$/g, '')
      // Example images of the mwe package
      if (known(name) || /^example-(image|grid)/.test(name)) continue
      if (!exists(name, GRAPHICS, project.graphicsDirs)) report('missing-file', doc, m.index, name)
    }
  }
}

function bodyLine(doc) {
  const m = /\\begin\s*\{document\}/.exec(doc.code)
  return m ? doc.lineAt(m.index) : 0
}

function cleanPath(path) {
  const out = []
  for (const part of path.split('/')) {
    if (part === '..') out.pop()
    else if (part && part !== '.') out.push(part)
  }
  return out.join('/')
}

function checkStyle(doc, project, report) {
  const { code, sentences, prose, math } = doc
  for (const pos of doc.displayDollars) report('display-dollars', doc, pos, snippet(doc, pos))

  for (const m of code.matchAll(/\\(bf|it|rm|sf|tt|sc|sl|centerline|over)(?![A-Za-z@])/g)) {
    report('obsolete-command', doc, m.index, `\\${m[1]} → ${OBSOLETE_COMMANDS[m[1]]}`)
  }
  for (const m of code.matchAll(/\\begin\s*\{eqnarray(\*?)\}/g)) report('obsolete-command', doc, m.index, `eqnarray${m[1]} → align${m[1]} (amsmath)`)
  for (const m of code.matchAll(/\\usepackage\s*(?:\[[^\]]{0,500}\]\s*)?\{([^}]{0,500})\}/g)) {
    for (const name of m[1].split(',').map(n => n.trim())) {
      if (Object.hasOwn(OBSOLETE_PACKAGES, name)) report('obsolete-package', doc, m.index, `${name} → ${OBSOLETE_PACKAGES[name]}`)
    }
  }

  const functionRe = new RegExp(`(?<![A-Za-z\\\\_^{@])(${MATH_FUNCTIONS.join('|')})(?![A-Za-z])`, 'g')
  for (const m of code.matchAll(functionRe)) {
    if (math[m.index]) report('math-function', doc, m.index, `${m[1]} → \\${m[1]}`)
  }

  if (!project.german && !project.activeQuotes) {
    for (const m of prose.matchAll(/(?<![^\s([{])"(?=[\p{L}\p{N}])|(?<=[\p{L}.,!?])"(?![^\s)\]}.,;:!?])/gu)) {
      report('straight-quotes', doc, m.index, snippet(doc, m.index))
    }
  }
  for (const m of sentences.matchAll(/\\(cite|citep|parencite|autocite|ref|eqref|pageref|footnote)(?![A-Za-z])/g)) {
    const gap = gapBefore(doc.text, m.index)
    if (!gap) continue
    const before = sentences.slice(Math.max(0, gap.start - 40), gap.start)
    if (m[1] === 'footnote') {
      if (!gap.newline && /[\p{L}\p{N}.,!?]$/u.test(before)) report('space-before-punctuation', doc, gap.start, snippet(doc, gap.start))
    } else if (m[1].endsWith('ref')) {
      // Only after a name like "Figure" or "Abb."
      const word = /(?<!\p{L})(\p{Lu}\p{L}*)\.?$/u.exec(before)?.[1]
      if (word && !SENTENCE_STARTS.has(word)) report('missing-tie', doc, gap.start, snippet(doc, gap.start))
    } else if (/[\p{L}\p{N}.)]$/u.test(before)) report('missing-tie', doc, gap.start, snippet(doc, gap.start))
  }
  for (const m of prose.matchAll(/(?<!\.)\.\.\.(?!\.)/g)) report('ellipsis', doc, m.index, snippet(doc, m.index))
  // Not dates (2020-01-05), phone numbers or 5-10-15
  for (const m of prose.matchAll(/(?<![\p{L}\p{N}/.+-])\d{1,4}-\d{1,4}(?![\p{L}\p{N}/-])/gu)) {
    const [a, b] = m[0].split('-').map(Number)
    if (a < b) report('number-range', doc, m.index, `${m[0]} → ${m[0].replace('-', '--')}`)
  }
  for (const m of prose.matchAll(/(?<=[\p{L}\p{N})])[ \t]+(?=[,;!?.](?:\s|$))/gu)) {
    // Something was blanked out here: look at the source
    const source = doc.text.slice(m.index, m.index + m[0].length)
    if (project.french && /[;!?]/.test(prose[m.index + m[0].length])) continue
    if (source.trim() === '') report('space-before-punctuation', doc, m.index, snippet(doc, m.index))
  }
  for (const m of prose.matchAll(/(?<!\p{L})(z\.B|d\.h|u\.a|i\.d\.R|o\.ä|u\.U|z\.T|s\.o|s\.u)\.(?!\p{L})/gu)) {
    report('abbreviation-space', doc, m.index, `${m[0]} → ${m[0].replace(/\.(?=\p{L})/gu, '.\\,')}`)
  }
  if (!project.german) {
    for (const m of prose.matchAll(/(?<!\p{L})(e\.g|i\.e|et al|cf|vs)\.[ ](?=[\p{Ll}\p{N}])/gu)) {
      if (doc.text.slice(m.index, m.index + m[0].length) === m[0]) report('abbreviation-space', doc, m.index, `${m[0].trim()} → ${m[0].trim()}\\ `)
    }
  }
}

/** The spaces before pos, at most one line break: { start, newline }, or null. */
function gapBefore(text, pos) {
  let start = pos
  let newline = false
  while (start > 0 && /\s/.test(text[start - 1])) {
    start--
    if (text[start] !== '\n') continue
    if (newline) return null
    newline = true
  }
  return start < pos ? { start, newline } : null
}

/** The line around a position, shortened. */
function snippet(doc, pos) {
  const start = Math.max(doc.text.lastIndexOf('\n', pos - 1) + 1, pos - 30)
  const lineEnd = doc.text.indexOf('\n', pos + 1)
  const end = Math.min(lineEnd === -1 ? doc.text.length : lineEnd, pos + 35)
  return doc.text.slice(start, end).replace(/\s+/g, ' ').trim()
}
