// Helpers for reading LaTeX source without compiling it.

const VERBATIM_ENVIRONMENTS =
  'verbatim\\*?|Verbatim\\*?|BVerbatim|LVerbatim|lstlisting|minted|comment|filecontents\\*?|alltt|luacode\\*?|pycode|sagesilent'

/**
 * The text with comments, verbatim material, \iffalse blocks and everything
 * after \end{document} replaced by spaces. Length and line breaks stay the
 * same, so positions in the result are positions in the text.
 */
export function maskLatex(text) {
  const out = text.split('')
  const blank = (from, to) => {
    for (let i = from; i < to && i < out.length; i++) if (out[i] !== '\n') out[i] = ' '
  }
  const beginRe = new RegExp(`\\\\begin\\s*\\{(${VERBATIM_ENVIRONMENTS})\\}`, 'y')
  const verbRe = /\\(?:verb\*?|lstinline(?:\[[^\]\n]*\])?|mintinline(?:\[[^\]\n]*\])?\{[^}\n]*\})(?![A-Za-z])/y
  const endDocumentRe = /\\end\s*\{document\}/y
  const iffalseRe = /\\iffalse(?![A-Za-z])/y
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '%') {
      const end = text.indexOf('\n', i)
      const stop = end === -1 ? text.length : end
      blank(i, stop)
      i = stop
      continue
    }
    if (ch !== '\\') {
      i++
      continue
    }
    beginRe.lastIndex = verbRe.lastIndex = endDocumentRe.lastIndex = iffalseRe.lastIndex = i
    let m
    if ((m = beginRe.exec(text))) {
      const endTag = `\\end{${m[1]}}`
      const end = text.indexOf(endTag, beginRe.lastIndex)
      const stop = end === -1 ? text.length : end
      blank(beginRe.lastIndex, stop)
      i = end === -1 ? stop : stop + endTag.length
    } else if ((m = verbRe.exec(text))) {
      const from = verbRe.lastIndex
      const delimiter = text[from] === '{' ? '}' : text[from]
      const lineEnd = text.indexOf('\n', from)
      const end = delimiter ? text.indexOf(delimiter, from + 1) : -1
      if (end === -1 || (lineEnd !== -1 && end > lineEnd)) i = from
      else {
        blank(from, end + 1)
        i = end + 1
      }
    } else if (endDocumentRe.exec(text)) {
      blank(endDocumentRe.lastIndex, text.length)
      break
    } else if (iffalseRe.exec(text)) {
      const stop = matchingFi(text, iffalseRe.lastIndex)
      blank(i, stop)
      i = stop
    } else {
      // Skip the escaped character too: \% starts no comment
      i += 2
    }
  }
  return out.join('')
}

/** End of the \fi (or start of the \else) that belongs to an \if at from. */
function matchingFi(text, from) {
  // \iff is a math symbol, \ifthenelse and friends take arguments
  const re = /\\(fi|else|if(?!f(?![A-Za-z])|thenelse|def\w|toggle|bool|str|blank|undef|csdef|num)[A-Za-z@]*)(?![A-Za-z@])/g
  re.lastIndex = from
  let depth = 1
  let m
  while ((m = re.exec(text))) {
    if (m[1] === 'fi') {
      if (--depth === 0) return re.lastIndex
    } else if (m[1] === 'else') {
      if (depth === 1) return re.lastIndex
    } else depth++
  }
  return text.length
}

/** Turns positions into 1-based line numbers. */
export function lineIndex(text) {
  const starts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return pos => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (starts[mid] <= pos) low = mid
      else high = mid - 1
    }
    return low + 1
  }
}

/** End (after the closing character) of the group that opens at pos, or -1. */
export function groupEnd(text, pos, open = '{', close = '}') {
  let depth = 0
  for (let i = pos; i < text.length; i++) {
    if (text[i] === '\\') {
      i++
      continue
    }
    if (open !== '{') {
      // Braces hide the closing character: [a{]}b]
      if (text[i] === '{') {
        const end = groupEnd(text, i)
        if (end === -1) return -1
        i = end - 1
        continue
      }
    }
    if (text[i] === open) depth++
    else if (text[i] === close && --depth === 0) return i + 1
  }
  return -1
}

/** Extensions of documents that contain LaTeX body text. */
export function isLatexPath(path) {
  return /\.(tex|ltx|latex|rtex|rnw|tikz|pgf|inc)$/i.test(path)
}
