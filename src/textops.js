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
    const parts = diffLines(a, b, { maxEditLength: MAX_LINE_EDIT_LENGTH, timeout })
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
