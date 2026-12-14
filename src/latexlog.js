// Small parser for LaTeX logs compiled with -file-line-error.
// It extracts errors, warnings and bad boxes; it does not try to be complete.
//
// Besides the messages themselves it follows which file TeX is reading
// ("(./sections/intro.tex" ... ")") and which page it is on ("[3"), so that
// warnings and bad boxes can be tied to a file and, for boxes built while a
// page is output, to a page.

const FILE_LINE_ERROR = /^(\.?\/?[^:\s][^:]*\.(?:tex|sty|cls|bib|bbl|ltx|def|cfg|clo|aux)):(\d+): (.*)$/
const LATEX_ERROR = /^! (.*)$/
const WARNING = /^((?:LaTeX|Package [\w.-]+|Class [\w.-]+)(?: \w+)? Warning): (.*)$/
const BADBOX = /^(Over|Under)full \\([hv])box \((?:(badness \d+)|([\d.]+pt) too (?:wide|high))\)(.*)$/
const BADBOX_LINES = / in (?:paragraph|alignment) at lines (\d+)--(\d+)/
const BADBOX_LINE = / detected at line (\d+)/
const ON_INPUT_LINE = /on input line (\d+)\.?$/
// TeX wraps log lines at this length (max_print_line, TeX Live default 79)
const WRAP_LENGTH = 79
// A file name right after "(" as TeX prints it when it opens a file
const OPEN_FILE = /^\(((?:\.{0,2}\/|[A-Za-z]:[\\/])?[^\s(){}[\]"]*?\.[A-Za-z][\w-]*)(?=[\s()[\]{}]|$)/

function cleanFile(file) {
  return file.replace(/^\.\//, '')
}

/** Rejoin lines that TeX broke at WRAP_LENGTH characters. */
function unwrap(lines) {
  const out = []
  let buffer = ''
  for (const line of lines) {
    buffer += line
    if (line.length !== WRAP_LENGTH) {
      out.push(buffer)
      buffer = ''
    }
  }
  if (buffer) out.push(buffer)
  return out
}

/**
 * Follows "(file" and ")" through the log, and "[<page>" for pages shipped
 * out. Only files from the project (relative paths) count as the current
 * file; system files such as /usr/.../article.cls are tracked for nesting
 * but ignored for attribution.
 */
class Position {
  constructor() {
    this.stack = []
    this.page = 1
  }

  get file() {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const file = this.stack[i]
      if (file && !file.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(file)) return cleanFile(file)
    }
    return undefined
  }

  /** Update the position from one (unwrapped) log line. */
  advance(line) {
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '(') {
        const m = line.slice(i).match(OPEN_FILE)
        if (m) {
          this.stack.push(m[1])
          i += m[0].length - 1
        } else {
          this.stack.push(null)
        }
      } else if (ch === ')') {
        this.stack.pop()
      } else if (ch === '[') {
        // "[3", "[3 <./figure.png>]" or "[3.3{...map}" (hyperref, acmart)
        // is the page TeX just finished
        const m = line.slice(i).match(/^\[(\d+)(?:\.\d+)*(?=[\s\]{<]|$)/)
        if (m) this.page = Number(m[1]) + 1
      }
    }
  }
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

function parseBadBox(line, position) {
  const m = line.match(BADBOX)
  if (!m) return null
  const [, overUnder, hv, badness, amount, rest] = m
  const box = {
    type: `${overUnder}full \\${hv}box`,
    file: position.file,
  }
  if (amount) box.amount = amount
  if (badness) box.badness = Number(badness.slice('badness '.length))
  const range = rest.match(BADBOX_LINES)
  const single = rest.match(BADBOX_LINE)
  if (range) {
    box.line = Number(range[1])
    if (range[2] !== range[1]) box.endLine = Number(range[2])
  } else if (single) {
    box.line = Number(single[1])
  } else if (/while \\output is active/.test(rest)) {
    box.page = position.page
    box.whileOutput = true
  }
  return box
}

export function parseLatexLog(log) {
  const lines = unwrap(log.split(/\r?\n/))
  const position = new Position()
  const errors = []
  const warnings = []
  const badBoxes = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    let m = line.match(FILE_LINE_ERROR)
    if (m) {
      // Context: the lines up to "l.<n>" show where the error happened
      let context = ''
      let contextEnd = i
      for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
        if (/^l\.\d+/.test(lines[j])) {
          context = (lines[j] + ' ' + (lines[j + 1] || '').trim()).trim()
          contextEnd = j + 1
          break
        }
      }
      errors.push({
        file: cleanFile(m[1]),
        line: Number(m[2]),
        message: m[3].trim(),
        context: context || undefined,
      })
      // The context lines are document text, skip them for the position
      i = contextEnd
      continue
    }

    m = line.match(LATEX_ERROR)
    if (m) {
      const offset = lines.slice(i + 1, i + 8).findIndex(l => /^l\.\d+/.test(l))
      const lineNo = offset >= 0 ? Number(lines[i + 1 + offset].match(/^l\.(\d+)/)[1]) : undefined
      errors.push({
        file: position.file,
        line: lineNo,
        message: m[1].trim(),
      })
      if (offset >= 0) i = i + 2 + offset
      continue
    }

    m = line.match(WARNING)
    if (m) {
      const pkg = m[1].match(/^Package ([\w.-]+)/)?.[1] || m[1].match(/^Class ([\w.-]+)/)?.[1]
      const prefix = pkg ? new RegExp(`^\\(${pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)\\s*`) : /^\s{2,}(?=\S)/
      const { text, next } = readContinuation(lines, i + 1, prefix)
      const message = (m[2] + text).replace(/\s+/g, ' ').trim()
      const lineNo = message.match(ON_INPUT_LINE)?.[1]
      warnings.push({
        kind: m[1],
        message,
        file: lineNo ? position.file : undefined,
        line: lineNo ? Number(lineNo) : undefined,
      })
      // The continuation lines can open or close files too
      for (let j = i; j < next; j++) position.advance(lines[j])
      i = next - 1
      continue
    }

    const box = parseBadBox(line, position)
    if (box) {
      badBoxes.push(box)
      // TeX shows the box content next, up to an empty line. It is document
      // text, so its parentheses and brackets must not move the position.
      let j = i + 1
      while (j < lines.length && j < i + 40 && lines[j].trim() !== '') j++
      i = j
      continue
    }

    position.advance(line)
  }

  return { errors, warnings, badBoxes }
}

/**
 * Merge bad boxes of the same kind at the same place ("Underfull \hbox in
 * paragraph at lines 195--206" eight times becomes one entry, count 8) and
 * put the ones that matter first: overfull boxes (text sticking into the
 * margin), largest first, then underfull ones.
 */
export function groupBadBoxes(boxes) {
  const groups = new Map()
  for (const box of boxes) {
    const where = box.whileOutput ? `page ${box.page}` : `${box.line}-${box.endLine ?? ''}`
    const key = `${box.type}|${box.file ?? ''}|${where}`
    const group = groups.get(key)
    if (!group) {
      const { whileOutput, ...rest } = box
      groups.set(key, { ...rest, ...(whileOutput ? { note: 'while a page was output' } : {}), count: 1 })
      continue
    }
    group.count++
    if (box.amount && parseFloat(box.amount) > parseFloat(group.amount ?? '0')) group.amount = box.amount
    if (box.badness > (group.badness ?? 0)) group.badness = box.badness
  }
  const overfullFirst = (a, b) => {
    const aOver = a.type.startsWith('Over')
    const bOver = b.type.startsWith('Over')
    if (aOver !== bOver) return aOver ? -1 : 1
    if (aOver) return parseFloat(b.amount ?? '0') - parseFloat(a.amount ?? '0')
    return 0
  }
  return [...groups.values()].sort(overfullFirst)
}

export function summariseLog(log, { maxItems = 30 } = {}) {
  const parsed = parseLatexLog(log)
  const grouped = groupBadBoxes(parsed.badBoxes)
  const cap = list => list.slice(0, maxItems)
  return {
    errors: cap(parsed.errors),
    warnings: cap(parsed.warnings),
    badBoxes: cap(grouped),
    counts: {
      errors: parsed.errors.length,
      warnings: parsed.warnings.length,
      badBoxes: parsed.badBoxes.length,
      overfullBoxes: parsed.badBoxes.filter(b => b.type.startsWith('Over')).length,
    },
  }
}
