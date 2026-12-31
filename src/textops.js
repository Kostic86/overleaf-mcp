// Text changes as ShareJS text operations, the format the Overleaf editor
// sends for every keystroke: a list of components, each either
// { p, i } (insert string i at position p) or { p, d } (delete string d at
// position p). Components apply in order; positions count UTF-16 code units
// of the document after the previous components, like JavaScript strings.

import { createHash } from 'node:crypto'
import { diffChars, diffLines } from 'diff'

// The character diff takes time that grows with the length of the text
// times the number of changes, and it blocks the whole server while it
// runs. It is only used on differing parts up to this many characters
// (old and new together); larger changes are first split by lines, and
// what is still too large is sent as one replacement.
const CHAR_DIFF_LIMIT = 4000
// Beyond this many changed lines the line diff is skipped as well
const MAX_LINE_EDIT_LENGTH = 2000
// Time all diffs for one operation may take together, in milliseconds;
// once it is used up, the remaining changes become single replacements
const DIFF_TIME_BUDGET_MS = 100

/** Length of the common start and the common end of a and b. */
function commonEnds(a, b) {
  let start = 0
  const max = Math.min(a.length, b.length)
  while (start < max && a[start] === b[start]) start++
  let end = 0
  while (end < max - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  return { start, end }
}

/** Add a component, joining it to the previous one where they touch. */
function push(op, component) {
  const last = op[op.length - 1]
  if (component.i !== undefined && last?.i !== undefined && last.p + last.i.length === component.p) {
    last.i += component.i
  } else if (component.d !== undefined && last?.d !== undefined && last.p === component.p) {
    last.d += component.d
  } else {
    op.push(component)
  }
}

/**
 * Line parts in the form diffLines gives them ({ value, added, removed }),
 * lined up on the lines that occur exactly once in a and once in b and
 * keep their order (patience diff). Everything between two such lines is
 * one removed and one added part. Null if no line can be lined up.
 * Time: n log n in the number of lines.
 */
function alignByUniqueLines(a, b) {
  const linesA = a.split(/(?<=\n)/)
  const linesB = b.split(/(?<=\n)/)
  const seen = new Map()
  linesA.forEach((line, i) => {
    const s = seen.get(line) ?? { a: 0, b: 0 }
    s.a++
    s.at = i
    seen.set(line, s)
  })
  const pairs = [] // [index in a, index in b], ordered by b
  for (const line of linesB) {
    const s = seen.get(line)
    if (s) s.b++
  }
  linesB.forEach((line, j) => {
    const s = seen.get(line)
    if (s?.a === 1 && s.b === 1) pairs.push([s.at, j])
  })
  // Longest run of pairs that is increasing in a as well
  const tails = []
  const before = []
  for (let k = 0; k < pairs.length; k++) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pairs[tails[mid]][0] < pairs[k][0]) lo = mid + 1
      else hi = mid
    }
    before[k] = lo > 0 ? tails[lo - 1] : -1
    tails[lo] = k
  }
  if (!tails.length) return null
  const anchors = []
  for (let k = tails[tails.length - 1]; k !== -1; k = before[k]) anchors.push(pairs[k])
  anchors.reverse()

  const parts = []
  let i = 0
  let j = 0
  const gap = (toA, toB) => {
    const removed = linesA.slice(i, toA).join('')
    const added = linesB.slice(j, toB).join('')
    if (removed) parts.push({ value: removed, removed: true })
    if (added) parts.push({ value: added, added: true })
  }
  for (const [x, y] of anchors) {
    gap(x, y)
    parts.push({ value: linesA[x] })
    i = x + 1
    j = y + 1
  }
  gap(linesA.length, linesB.length)
  return parts
}

/**
 * Add the components that turn oldPart, found at pos in the text as the
 * previous components left it, into newPart, using diffs until deadline
 * (a performance.now() time). byLines: whether a large
 * change may still be split by lines (once is enough).
 */
function change(op, pos, oldPart, newPart, deadline, byLines = true) {
  const { start, end } = commonEnds(oldPart, newPart)
  const a = oldPart.slice(start, oldPart.length - end)
  const b = newPart.slice(start, newPart.length - end)
  let at = pos + start
  if (!a && !b) return
  const timeout = deadline - performance.now()
  if (timeout <= 0) {
    // No time left: one replacement
  } else if (a.length + b.length <= CHAR_DIFF_LIMIT) {
    const parts = diffChars(a, b, { maxEditLength: CHAR_DIFF_LIMIT, timeout })
    if (parts) {
      for (const part of parts) {
        if (part.added) {
          push(op, { p: at, i: part.value })
          at += part.value.length
        } else if (part.removed) {
          push(op, { p: at, d: part.value })
        } else {
          at += part.value.length
        }
      }
      return
    }
  } else if (byLines && (a.includes('\n') || b.includes('\n'))) {
    let parts = diffLines(a, b, { maxEditLength: MAX_LINE_EDIT_LENGTH, timeout })
    if (!parts) {
      // Too many changed lines for the diff: line up the lines that occur
      // once on both sides instead, so that scattered changes stay apart
      // (as tracked changes, one replacement of everything would be one
      // suggestion of the whole document). Fast, so it gets its own budget.
      parts = alignByUniqueLines(a, b)
      deadline = Math.max(deadline, performance.now() + DIFF_TIME_BUDGET_MS)
    }
    if (parts && parts.length > 1) {
      // Each run of removed and added lines is a change of its own
      let removed = ''
      let added = ''
      const flush = () => {
        if (removed || added) change(op, at, removed, added, deadline, false)
        at += added.length
        removed = added = ''
      }
      for (const part of parts) {
        if (part.added) added += part.value
        else if (part.removed) removed += part.value
        else {
          flush()
          at += part.value.length
        }
      }
      flush()
      return
    }
  }
  if (a) push(op, { p: at, d: a })
  if (b) push(op, { p: at, i: b })
}

/**
 * The operation that turns oldText into newText, with components as small
 * as a diff finds them, so that text others type at the same time ends up
 * in the right place. The time it takes is bounded: large changes become
 * larger components.
 */
export function textOp(oldText, newText) {
  const op = []
  if (oldText !== newText) change(op, 0, oldText, newText, performance.now() + DIFF_TIME_BUDGET_MS)
  return op
}

/**
 * The operation that replaces oldPart, found at position at, by newPart.
 * For edits whose place is known, without comparing the whole document.
 */
export function replacementOp(at, oldPart, newPart) {
  const op = []
  change(op, at, oldPart, newPart, performance.now() + DIFF_TIME_BUDGET_MS)
  return op
}

/** Apply an operation; throws if a delete does not match, like ShareJS. */
export function applyTextOp(text, op) {
  for (const c of op) {
    if (c.i !== undefined) {
      text = text.slice(0, c.p) + c.i + text.slice(c.p)
    } else {
      if (text.slice(c.p, c.p + c.d.length) !== c.d) {
        throw new Error('Delete component does not match')
      }
      text = text.slice(0, c.p) + text.slice(c.p + c.d.length)
    }
  }
  return text
}

/** The content hash document-updater checks an update against. */
export function docHash(text) {
  return createHash('sha1')
    .update('blob ' + text.length + '\x00')
    .update(text, 'utf8')
    .digest('hex')
}
