// BibTeX entries from DOIs (doi.org content negotiation, which Crossref,
// DataCite and the other DOI registries answer, arXiv included).

export class BibtexError extends Error {}

const DOI_PATTERN = /^10\.\d{4,9}\/\S+$/

// arXiv identifiers: 2101.00001 (since 2007) or hep-th/9901001 (before)
const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(v\d+)?$/i

/**
 * "https://doi.org/10.1/x", "doi:10.1/x" or "10.1/x" → "10.1/x". arXiv
 * papers may also be given as "arXiv:2101.00001" or an arxiv.org link;
 * they have DataCite DOIs 10.48550/arXiv.<id> (without the version).
 */
export function normaliseDoi(input) {
  const raw = String(input || '').trim()
  const arxiv = raw
    .replace(/^https?:\/\/(www\.)?(export\.)?arxiv\.org\/(abs|pdf)\//i, '')
    .replace(/^arxiv:\s*/i, '')
    .replace(/\.pdf$/i, '')
  if (arxiv !== raw && ARXIV_ID.test(arxiv)) {
    return `10.48550/arXiv.${ARXIV_ID.exec(arxiv)[1]}`
  }
  const doi = raw
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim()
  if (!DOI_PATTERN.test(doi)) {
    throw new BibtexError(`Not a DOI: "${input}" (expected something like 10.1000/xyz123)`)
  }
  return doi
}

/**
 * Fetch the BibTeX entry for a DOI. The registries limit how fast one may
 * ask (429), so it tries again after a pause. fetchFn is injectable for tests.
 */
export async function fetchBibtex(doi, { fetchFn = fetch, timeoutMs = 20000, retries = 2, pauseMs = 1500 } = {}) {
  let res
  try {
    res = await fetchFn(`https://doi.org/${encodeURI(doi)}`, {
      headers: { Accept: 'application/x-bibtex; charset=utf-8', 'User-Agent': 'overleaf-mcp/0.1' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw new BibtexError(`Could not reach doi.org for ${doi}: ${err.message}`)
  }
  if ((res.status === 429 || res.status === 503) && retries > 0) {
    const asked = Number(res.headers.get('retry-after')) * 1000
    await new Promise(resolve => setTimeout(resolve, Math.min(Math.max(asked || 0, pauseMs), 10000)))
    return fetchBibtex(doi, { fetchFn, timeoutMs, retries: retries - 1, pauseMs: pauseMs * 2 })
  }
  if (res.status === 404) throw new BibtexError(`DOI not found: ${doi}`)
  if (!res.ok) throw new BibtexError(`doi.org answered ${res.status} for ${doi}`)
  const text = (await res.text()).trim()
  if (!text.startsWith('@')) {
    throw new BibtexError(`No BibTeX available for ${doi} (the registry sent something else)`)
  }
  return text
}

/** Split an entry into type, key and fields (name → raw value). */
export function parseEntry(bibtex) {
  const head = /^\s*@(\w+)\s*\{\s*([^,\s]*)\s*,/.exec(bibtex)
  if (!head) throw new BibtexError('Could not read the BibTeX entry')
  const type = head[1].toLowerCase()
  const key = head[2]
  const body = bibtex.slice(head[0].length, bibtex.lastIndexOf('}'))
  const fields = []
  let i = 0
  while (i < body.length) {
    const m = /^\s*,?\s*([A-Za-z][\w-]*)\s*=\s*/.exec(body.slice(i))
    if (!m) break
    i += m[0].length
    let value = ''
    if (body[i] === '{' || body[i] === '"') {
      const open = body[i]
      const close = open === '{' ? '}' : '"'
      let depth = 0
      const start = i
      for (; i < body.length; i++) {
        const ch = body[i]
        if (ch === '\\') {
          i++
          continue
        }
        if (open === '{' && ch === '{') depth++
        else if (ch === close && (open === '"' ? i > start : --depth === 0)) {
          i++
          break
        }
      }
      value = body.slice(start, i)
    } else {
      const end = body.slice(i).search(/\s*(,|$)/)
      value = body.slice(i, i + end)
      i += end
    }
    fields.push([m[1].toLowerCase(), value.trim()])
  }
  return { type, key, fields }
}

/** Write an entry with one field per line. */
export function formatEntry({ type, key, fields }) {
  const lines = fields.map(([name, value]) => `  ${name} = ${value}`)
  return `@${type}{${key},\n${lines.join(',\n')}\n}`
}

/** Citation keys and DOIs (lower case) already in a .bib file. */
export function scanBib(text) {
  const keys = new Set()
  const dois = new Map()
  const entryRe = /@(\w+)\s*\{\s*([^,\s]+)\s*,/g
  let m
  while ((m = entryRe.exec(text))) {
    if (['comment', 'string', 'preamble'].includes(m[1].toLowerCase())) continue
    keys.add(m[2])
    const rest = text.slice(entryRe.lastIndex)
    const next = rest.search(/\n\s*@\w+\s*\{/)
    const doi = /\bdoi\s*=\s*[{"]\s*([^}"]+?)\s*[}"]/i.exec(next === -1 ? rest : rest.slice(0, next))
    if (doi) dois.set(doi[1].replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').toLowerCase(), m[2])
  }
  return { keys, dois }
}

/** Key from the first author's last name and the year, e.g. "smith2020". */
export function suggestKey(entry) {
  const field = name => entry.fields.find(([n]) => n === name)?.[1]?.replace(/^[{"]|[}"]$/g, '') || ''
  const author = field('author').split(/\s+and\s+/i)[0] || field('editor').split(/\s+and\s+/i)[0] || ''
  const last = (author.includes(',') ? author.split(',')[0] : author.split(/\s+/).pop() || '')
    .normalize('NFD')
    .replace(/\\.|[{}]/g, '')
    .replace(/[^A-Za-z]/g, '')
    .toLowerCase()
  const year = (field('year').match(/\d{4}/) || [''])[0]
  return `${last || 'ref'}${year}` || entry.key
}

/** key, or key + a, b, c … if it is taken. */
export function uniqueKey(key, taken) {
  if (!taken.has(key)) return key
  for (const suffix of 'abcdefghijklmnopqrstuvwxyz') {
    if (!taken.has(key + suffix)) return key + suffix
  }
  let n = 2
  while (taken.has(`${key}${n}`)) n++
  return `${key}${n}`
}
