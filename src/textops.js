// Text changes as ShareJS text operations, the format the Overleaf editor
// sends for every keystroke: a list of components, each either
// { p, i } (insert string i at position p) or { p, d } (delete string d at
// position p). Components apply in order; positions count UTF-16 code units
// of the document after the previous components, like JavaScript strings.

import { createHash } from 'node:crypto'
import { diffChars } from 'diff'

// Beyond this many changed characters the character diff gets slow; the
// change is then sent as one replacement of the differing middle part
const MAX_DIFF_EDIT_LENGTH = 20000

/** One replacement of everything between the common start and end. */
function replaceMiddle(oldText, newText) {
  let start = 0
  const max = Math.min(oldText.length, newText.length)
  while (start < max && oldText[start] === newText[start]) start++
  let end = 0
  while (
    end < max - start &&
    oldText[oldText.length - 1 - end] === newText[newText.length - 1 - end]
  ) end++
  const op = []
  const deleted = oldText.slice(start, oldText.length - end)
  const inserted = newText.slice(start, newText.length - end)
  if (deleted) op.push({ p: start, d: deleted })
  if (inserted) op.push({ p: start, i: inserted })
  return op
}

/**
 * The operation that turns oldText into newText, as small as a character
 * diff finds it, so that text others type at the same time ends up in the
 * right place.
 */
export function textOp(oldText, newText) {
  if (oldText === newText) return []
  const parts = diffChars(oldText, newText, { maxEditLength: MAX_DIFF_EDIT_LENGTH })
  if (!parts) return replaceMiddle(oldText, newText)
  const op = []
  let pos = 0
  for (const part of parts) {
    if (part.added) {
      const last = op[op.length - 1]
      if (last?.i !== undefined && last.p + last.i.length === pos) last.i += part.value
      else op.push({ p: pos, i: part.value })
      pos += part.value.length
    } else if (part.removed) {
      const last = op[op.length - 1]
      if (last?.d !== undefined && last.p === pos) last.d += part.value
      else op.push({ p: pos, d: part.value })
    } else {
      pos += part.value.length
    }
  }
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
