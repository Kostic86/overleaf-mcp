// Small parser for LaTeX logs compiled with -file-line-error.
// It extracts errors, warnings and bad boxes; it does not try to be complete.

const FILE_LINE_ERROR = /^(\.?\/?[^:\s][^:]*\.(?:tex|sty|cls|bib|bbl|ltx|def|cfg|clo|aux)):(\d+): (.*)$/
const LATEX_ERROR = /^! (.*)$/
const WARNING = /^((?:LaTeX|Package [\w.-]+|Class [\w.-]+)(?: \w+)? Warning): (.*)$/
const BADBOX = /^((?:Over|Under)full \\[hv]box .*?)(?: in (?:paragraph|alignment) at lines (\d+)--(\d+)| detected at line (\d+)|has occurred while \\output is active)?/
const ON_INPUT_LINE = /on input line (\d+)\.?$/

function cleanFile(file) {
  return file.replace(/^\.\//, '')
}

/** Join continuation lines of a warning ("(pkg)   more text"). */
function readContinuation(lines, start, prefixPattern) {
  let text = ''
  let i = start
  while (i < lines.length && prefixPattern.test(lines[i])) {
    text += ' ' + lines[i].replace(prefixPattern, '').trim()
    i++
  }
  return { text, next: i }
}

export function parseLatexLog(log) {
  const lines = log.split(/\r?\n/)
  const errors = []
  const warnings = []
  const badBoxes = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    let m = line.match(FILE_LINE_ERROR)
    if (m) {
      // Context: the lines up to "l.<n>" show where the error happened
      let context = ''
      for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
        if (/^l\.\d+/.test(lines[j])) {
          context = (lines[j] + ' ' + (lines[j + 1] || '').trim()).trim()
          break
        }
      }
      errors.push({
        file: cleanFile(m[1]),
        line: Number(m[2]),
        message: m[3].trim(),
        context: context || undefined,
      })
      continue
    }

    m = line.match(LATEX_ERROR)
    if (m) {
      const lineMatch = lines
        .slice(i + 1, i + 8)
        .map(l => l.match(/^l\.(\d+)/))
        .find(Boolean)
      errors.push({
        message: m[1].trim(),
        line: lineMatch ? Number(lineMatch[1]) : undefined,
      })
      continue
    }

    m = line.match(WARNING)
    if (m) {
      const pkg = m[1].match(/^Package ([\w.-]+)/)?.[1] || m[1].match(/^Class ([\w.-]+)/)?.[1]
      const prefix = pkg ? new RegExp(`^\\(${pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)\\s*`) : /^\s{2,}(?=\S)/
      const { text, next } = readContinuation(lines, i + 1, prefix)
      let message = (m[2] + text).replace(/\s+/g, ' ').trim()
      const lineNo = message.match(ON_INPUT_LINE)?.[1]
      warnings.push({
        kind: m[1],
        message,
        line: lineNo ? Number(lineNo) : undefined,
      })
      i = next - 1
      continue
    }

    m = line.match(BADBOX)
    if (m && /^(Over|Under)full/.test(line)) {
      badBoxes.push({
        message: m[1].trim(),
        lines: m[2] ? `${m[2]}–${m[3]}` : m[4] || undefined,
      })
    }
  }

  return { errors, warnings, badBoxes }
}

export function summariseLog(log, { maxItems = 30 } = {}) {
  const parsed = parseLatexLog(log)
  const cap = list => list.slice(0, maxItems)
  return {
    errors: cap(parsed.errors),
    warnings: cap(parsed.warnings),
    badBoxes: cap(parsed.badBoxes),
    counts: {
      errors: parsed.errors.length,
      warnings: parsed.warnings.length,
      badBoxes: parsed.badBoxes.length,
    },
  }
}
