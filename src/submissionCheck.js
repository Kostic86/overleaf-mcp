// Checks before submitting a paper: length, format, anonymity, open items,
// references and alt texts, against the rules of a conference profile
// (src/venues). Works on the sources; prefers telling where to look over
// silence, but only "problem" findings are things that are clearly wrong.

import { groupEnd, isLatexPath, lineIndex, maskLatex } from './latexText.js'

const MAX_PLACES = 15
const GRAPHICS = ['', '.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg', '.PDF', '.PNG', '.JPG', '.JPEG']

// Arguments of these commands hold author details, which anonymous class
// options hide
const AUTHOR_COMMANDS = new Set(
  'hypersetup author authors email orcid affiliation institution department country city state ror authorFootnote authornote additionalaffiliation thanks authorsaddresses anon shortauthors'.split(' ')
)
const OPEN_COMMANDS = new Set('todo TODO fixme FIXME placeholder missingfigure tbd TBD unsure'.split(' '))
const DEFINITION =
  /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand)\*?\s*(?:\{\\([A-Za-z@]+)\}|\\([A-Za-z@]+))\s*(?:\[(\d)\])?\s*(?:\[[^\]]*\])?\s*|\\(?:New|Renew|Provide|Declare)DocumentCommand\s*\{?\\([A-Za-z@]+)\}?\s*\{([^}]*)\}\s*|\\[gex]?def\s*\\([A-Za-z@]+)((?:#\d)*)\s*/g
const SELF_REFERENCE =
  /\b(?:(?:our|my)\s+(?:own\s+)?(?:previous|prior|earlier|past|recent)\s+(?:work|study|studies|paper|papers|research|publications?|findings|projects?)|in\s+our\s+(?:previous|prior|earlier)|we\s+(?:have\s+)?previously\s+(?:showed|shown|reported|found|described|published|argued|studied)|(?:unsere|meine)[nm]?\s+(?:früheren|bisherigen|vorherigen)\s+(?:Arbeit|Studie|Forschung))/gi
const AI_MENTION = /\b(?:AI|A\.I\.|artificial intelligence|generative|language models?|LLMs?|ChatGPT|GPT-?\d|Claude|Copilot|Gemini|DeepL|KI|künstliche Intelligenz)\b/i

/** One LaTeX file prepared for the checks. */
function prepare({ path, text }) {
  const masked = maskLatex(text)
  const lineAt = lineIndex(text)
  const definitions = []
  DEFINITION.lastIndex = 0
  let m
  while ((m = DEFINITION.exec(masked))) {
    const name = m[1] || m[2] || m[4] || m[6]
    const args = m[3] ? Number(m[3]) : m[5] != null ? (m[5].match(/[mo]/g) || []).length : m[7] ? m[7].length / 2 : 0
    let end = DEFINITION.lastIndex
    let body = ''
    if (masked[end] === '{') {
      const close = groupEnd(masked, end)
      if (close !== -1) {
        body = masked.slice(end + 1, close - 1)
        end = close
      }
    }
    definitions.push({ name, args, body, from: m.index, to: end })
    DEFINITION.lastIndex = Math.max(end, DEFINITION.lastIndex)
  }
  // Text without the definitions themselves
  const chars = masked.split('')
  for (const d of definitions) for (let i = d.from; i < d.to; i++) if (chars[i] !== '\n') chars[i] = ' '
  return { path, text, masked, code: chars.join(''), lineAt, definitions }
}

/** The [..] and {..} groups right after pos: [{ open, from, to, content }]. */
function argumentsAt(text, pos, max = 9) {
  const out = []
  let end = pos
  for (let n = 0; n < max; n++) {
    let start = end
    while (text[start] === ' ' || text[start] === '\t' || (text[start] === '\n' && text[start + 1] !== '\n')) start++
    const open = text[start]
    if (open !== '{' && open !== '[') break
    const close = groupEnd(text, start)
    if (close === -1) break
    out.push({ open, from: start, to: close, content: text.slice(start + 1, close - 1) })
    end = close
  }
  return out
}

/** Uses of \name in the code: [{ pos, args }]. */
function uses(doc, names) {
  const out = []
  const re = /\\([A-Za-z@]+)\*?/g
  let m
  while ((m = re.exec(doc.code))) {
    if (names.has(m[1])) out.push({ name: m[1], pos: m.index, end: re.lastIndex, args: argumentsAt(doc.code, re.lastIndex) })
  }
  return out
}

function environments(doc, name) {
  const re = new RegExp(`\\\\begin\\s*\\{(${name})\\}`, 'g')
  const out = []
  let m
  while ((m = re.exec(doc.code))) {
    const endTag = `\\end{${m[1]}}`
    const end = doc.code.indexOf(endTag, re.lastIndex)
    out.push({ name: m[1], from: m.index, bodyFrom: re.lastIndex, to: end === -1 ? doc.code.length : end + endTag.length, bodyTo: end === -1 ? doc.code.length : end })
  }
  return out
}

const short = s => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > 70 ? `${one.slice(0, 67)}…` : one
}

/** Rough word count of LaTeX text (for the abstract). */
export function countWords(latex) {
  const plain = latex
    .replace(/\$[^$]*\$/g, ' x ')
    .replace(/\\(?:cite[a-z]*|ref|label|url|href)\*?(?:\[[^\]]*\])*\{[^}]*\}/g, ' x ')
    .replace(/\\[A-Za-z@]+\*?/g, ' ')
    .replace(/[{}[\]~]/g, ' ')
  return (plain.match(/[\p{L}\p{N}][\p{L}\p{N}'’.,:-]*/gu) || []).length
}

/** The class and its options from \documentclass. */
export function documentClass(docs, mainPath) {
  const ordered = [...docs].sort((a, b) => (b.path === mainPath) - (a.path === mainPath))
  for (const doc of ordered) {
    const m = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/.exec(doc.code)
    if (m) {
      return {
        name: m[2].trim(),
        options: (m[1] || '').split(',').map(o => o.trim()).filter(Boolean),
        at: `${doc.path}:${doc.lineAt(m.index)}`,
      }
    }
  }
  return null
}

/**
 * files: [{ path, text }] LaTeX documents of the project; paths: all file
 * paths; venue: a profile or null; words: texcount result or { error };
 * lint: findings of lintLatex; bib: report of checkBibliography; people:
 * [{ first_name, last_name, email }] who have access to the project;
 * options: { anonymous, maxWords, minWords }.
 */
export function checkSubmission({ files, paths = [], mainPath = null, venue = null, words = null, lint = [], bib = null, people = [], options = {} }) {
  const docs = files.filter(f => isLatexPath(f.path)).map(prepare)
  const problems = []
  const warnings = []
  const passed = []
  const notChecked = []
  const add = (list, check, message, places) => {
    const item = { check, message }
    if (places?.length) {
      item.at = places.slice(0, MAX_PLACES)
      if (places.length > MAX_PLACES) item.more = places.length - MAX_PLACES
    }
    list.push(item)
  }
  const where = (doc, pos, detail) => `${doc.path}:${doc.lineAt(pos)}${detail ? `: ${detail}` : ''}`
  const allDefinitions = new Map(docs.flatMap(d => d.definitions.map(def => [def.name, def])))
  const cls = documentClass(docs, mainPath)
  const pathSet = new Set(paths)

  // --- Format ----------------------------------------------------------
  const anonOptions = venue?.anonymity?.classOptions || []
  if (venue?.format?.documentclass) {
    const before = problems.length + warnings.length
    if (!cls) add(problems, 'format', 'No \\documentclass found')
    else {
      if (cls.name !== venue.format.documentclass) {
        add(problems, 'format', `The paper uses the class ${cls.name}; ${venue.name} expects ${venue.format.documentclass}`, [cls.at])
      }
      const missing = (venue.format.options || []).filter(o => !anonOptions.includes(o) && !cls.options.includes(o))
      if (missing.length && cls.name === venue.format.documentclass) {
        add(problems, 'format', `Class options missing for the submission: ${missing.join(', ')} (expected: \\documentclass[${venue.format.options.join(',')}]{${venue.format.documentclass}})`, [cls.at])
      }
    }
    for (const { command, instead } of venue.checks?.avoidCommands || []) {
      const found = docs.flatMap(d => uses(d, new Set([command])).map(u => where(d, u.pos)))
      if (found.length) add(warnings, 'format', `\\${command} is used ${found.length} time(s); ${venue.name} asks for ${instead}`, found)
    }
    if (problems.length + warnings.length === before) passed.push('format')
  }

  // --- Length ----------------------------------------------------------
  const length = venue?.length || {}
  const max = options.maxWords ?? length.max ?? null
  const min = options.minWords ?? length.min ?? null
  let counted = null
  if (words && !words.error) {
    const withCaptions = words.textWords + words.headWords + words.outside
    const withoutCaptions = words.textWords + words.headWords
    const excludesCaptions = (length.excludes || []).includes('captions')
    counted = excludesCaptions ? withoutCaptions : withCaptions
    const what = excludesCaptions ? 'words without captions' : 'words'
    const before = problems.length + warnings.length
    if ((length.unit || 'words') === 'words' || options.maxWords || options.minWords) {
      if (max && counted > max) add(problems, 'length', `${counted} ${what}; the limit is ${max}`)
      if (min && counted < min) add(problems, 'length', `${counted} ${what}; at least ${min} are asked for`)
      if (length.hardMax && counted > length.hardMax) add(problems, 'length', `${counted} ${what}; above ${length.hardMax} the paper is desk-rejected unless the length is well justified`)
      const [low, high] = length.recommended || []
      if (high && counted > high && !(length.hardMax && counted > length.hardMax)) add(warnings, 'length', `${counted} ${what}; ${low}–${high} are recommended. Make sure the contribution justifies the length.`)
      if (low && counted < low && !min) add(warnings, 'length', `${counted} ${what}; ${low}–${high} are recommended${length.notes?.some(n => /short/i.test(n)) ? ' (shorter papers count as short papers)' : ''}`)
    }
    if ((length.excludes || []).includes('appendices') && docs.some(d => /\\appendix(?![A-Za-z])|\\begin\s*\{appendices\}/.test(d.code))) {
      add(warnings, 'length', 'The count includes the appendix, which does not count for this venue: subtract it (word_count on a file with only the main text, or count by hand)')
    }
    if (problems.length + warnings.length === before) passed.push('length')
  } else if (words?.error) notChecked.push(`length: the word count failed (${words.error})`)
  const abstractMax = options.abstractMax ?? length.abstractMax ?? null
  const abstracts = docs.flatMap(d => environments(d, 'abstract').map(env => ({ doc: d, env })))
  let abstractWords = null
  if (abstracts.length) {
    const { doc, env } = abstracts[0]
    abstractWords = countWords(doc.code.slice(env.bodyFrom, env.bodyTo))
    if (abstractMax && abstractWords > abstractMax) add(problems, 'length', `The abstract has about ${abstractWords} words; at most ${abstractMax} are allowed`, [where(doc, env.from)])
  }

  // --- Anonymity -------------------------------------------------------
  const anonymity = venue?.anonymity
  const wantAnonymous = options.anonymous ?? anonymity?.required ?? false
  if (wantAnonymous) {
    const before = problems.length + warnings.length
    const hidingOptions = anonOptions.length ? anonOptions : ['anonymous']
    const missingOptions = hidingOptions.filter(o => !cls?.options.includes(o))
    const hidden = cls && !missingOptions.length
    if (cls && missingOptions.length) {
      add(problems, 'anonymity', `The class option ${missingOptions.join(', ')} is missing, so the authors appear in the PDF`, [cls.at])
    }
    // Own commands that show only their first argument, like \blind{anonymous}{real}
    const firstOnly = new Set([...allDefinitions.values()].filter(d => d.args >= 2 && d.body.trim() === '#1').map(d => d.name))
    const hiddenRanges = new Map(docs.map(d => [d, []]))
    for (const doc of docs) {
      for (const u of uses(doc, new Set([...AUTHOR_COMMANDS, ...firstOnly]))) {
        const braces = u.args.filter(a => a.open === '{')
        if (firstOnly.has(u.name)) braces.slice(1).forEach(a => hiddenRanges.get(doc).push([a.from, a.to]))
        else if (u.args.length) hiddenRanges.get(doc).push([u.pos, u.args.at(-1).to])
        if (!hidden && u.name === 'author' && braces[0] && !/anonym/i.test(braces[0].content) && braces[0].content.trim()) {
          add(problems, 'anonymity', `\\author shows a name: ${short(braces[0].content)}`, [where(doc, u.pos)])
        }
      }
      for (const env of environments(doc, 'anonsuppress')) hiddenRanges.get(doc).push([env.from, env.to])
    }
    const visible = doc => {
      const chars = doc.code.split('')
      for (const [from, to] of hiddenRanges.get(doc)) for (let i = from; i < to; i++) if (chars[i] !== '\n') chars[i] = ' '
      return chars.join('')
    }
    const texts = new Map(docs.map(d => [d, visible(d)]))
    // Names of the people on the project
    const names = new Set()
    for (const p of people) {
      const last = p.last_name?.trim()
      if (last && last.length >= 3 && /\p{Lu}/u.test(last[0])) names.add(last)
    }
    const namePlaces = []
    const emailPlaces = []
    const selfPlaces = []
    const urlPlaces = []
    for (const [doc, body] of texts) {
      for (const name of names) {
        const re = new RegExp(`(?<![\\p{L}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'gu')
        let m
        while ((m = re.exec(body))) namePlaces.push(where(doc, m.index, name))
      }
      for (const m of body.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)) emailPlaces.push(where(doc, m.index, m[0]))
      for (const m of body.matchAll(SELF_REFERENCE)) selfPlaces.push(where(doc, m.index, m[0]))
      for (const u of uses({ ...doc, code: body }, new Set(['url', 'href']))) {
        const target = doc.text.slice(u.args[0]?.from + 1, u.args[0]?.to - 1)
        if (!target || /anonymous\.4open\.science|anonymous|doi\.org/i.test(target)) continue
        const personal = [...names].some(n => target.toLowerCase().includes(n.toLowerCase().split(' ').at(-1)))
        if (personal || /github\.com|gitlab\.|osf\.io|zenodo\.org|huggingface\.co|figshare|bitbucket|\.edu\b|uni-[a-z]+\.de|ac\.uk/i.test(target)) {
          urlPlaces.push(where(doc, u.pos, target))
        }
      }
      // pdfauthor in \hypersetup
      for (const m of doc.code.matchAll(/pdfauthor\s*=\s*\{?([^,}\n]*)/g)) {
        if (m[1].trim() && !/anonym/i.test(m[1])) add(problems, 'anonymity', 'The PDF metadata names the authors (pdfauthor in \\hypersetup)', [where(doc, m.index)])
      }
    }
    if (namePlaces.length) add(warnings, 'anonymity', 'Names of people on this project appear in the visible text. Fine for citations in the third person; otherwise they reveal the authors.', namePlaces)
    if (emailPlaces.length) add(warnings, 'anonymity', 'E-mail addresses in the visible text', emailPlaces)
    if (selfPlaces.length) add(warnings, 'anonymity', 'Refers to own earlier work in the first person; cite it in the third person ("Smith et al. showed")', selfPlaces)
    if (urlPlaces.length) add(warnings, 'anonymity', 'Links that may reveal the authors (repositories, institutions); use an anonymous copy (e.g. anonymous.4open.science or an anonymous OSF view link)', urlPlaces)
    // Acknowledgments: acmart hides acks with anonymous, eusset does not
    const acks = docs.flatMap(d => [
      ...environments(d, 'acks').map(e => ({ d, pos: e.from, env: true })),
      ...[...texts.get(d).matchAll(/\\section\*?\s*\{\s*(?:Acknowledg|Danksagung|Funding)/gi)].map(m => ({ d, pos: m.index })),
    ])
    const hidesAcks = hidden && cls?.name === 'acmart'
    const shownAcks = acks.filter(a => !(a.env && hidesAcks))
    if (shownAcks.length) add(warnings, 'anonymity', `Acknowledgments are visible in the submission${cls?.name === 'eusset' ? ' (eusset does not hide the acks environment; wrap it in anonsuppress)' : ''}; remove names, grants and partner organisations that reveal the authors`, shownAcks.map(a => where(a.d, a.pos)))
    if (problems.length + warnings.length === before) passed.push('anonymity')
    notChecked.push('anonymity: figures and screenshots, supplementary material, and descriptions of study sites or ethics boards that reveal the institution')
  }

  // --- Open items ------------------------------------------------------
  {
    const own = [...allDefinitions.values()].filter(d => /^(?:todo|fixme|tbd|placeholder|missing|xxx)/i.test(d.name)).map(d => d.name)
    const names = new Set([...OPEN_COMMANDS, ...own])
    const places = []
    for (const doc of docs) {
      for (const u of uses(doc, names)) {
        const arg = u.args.find(a => a.open === '{')
        places.push(where(doc, u.pos, `\\${u.name}${arg ? `{${short(arg.content)}}` : ''}`))
      }
      for (const m of doc.code.matchAll(/(?<![\\A-Za-z])(?:TODO|TBD|FIXME|XXX)(?![A-Za-z])|(?<!\\)\?\?+|\b[Ll]orem ipsum\b|\[citation needed\]/g)) {
        places.push(where(doc, m.index, short(doc.code.slice(m.index, doc.code.indexOf('\n', m.index) === -1 ? undefined : doc.code.indexOf('\n', m.index)))))
      }
      // Own image commands that draw a "missing" frame when the file is not there
      for (const def of doc.definitions) {
        if (!/\\IfFileExists/.test(def.body) || !/\\includegraphics/.test(def.body)) continue
        for (const d of docs) {
          for (const u of uses(d, new Set([def.name]))) {
            const file = u.args.filter(a => a.open === '{').at(-1)?.content.trim()
            if (file && !GRAPHICS.some(ext => pathSet.has(file + ext))) places.push(where(d, u.pos, `\\${def.name}: ${file} is missing`))
          }
        }
      }
    }
    if (places.length) add(problems, 'open-items', `${places.length} open item(s): to-do notes, placeholders or missing figures. Incomplete papers are desk-rejected at many venues.`, places)
    else passed.push('open-items')
  }

  // --- References ------------------------------------------------------
  {
    const before = problems.length + warnings.length
    if (bib) {
      if (bib.undefinedCitations?.length) {
        add(problems, 'references', `${bib.undefinedCitations.length} citation(s) without a bibliography entry`, bib.undefinedCitations.map(c => `${c.usedAt[0]}: ${c.key}${c.similar ? ` (similar: ${c.similar.join(', ')})` : ''}`))
      }
      if (bib.missingBibFiles?.length) add(problems, 'references', 'Bibliography files that are not in the project', bib.missingBibFiles.map(f => `${f.at}: ${f.file}`))
      if (bib.incomplete?.length) add(warnings, 'references', `${bib.incomplete.length} cited entr(y/ies) lack required fields; complete_references fills them from the DOI`, bib.incomplete.map(e => `${e.at}: ${e.key} (${e.missing.join(', ')})`))
      if (bib.syntaxProblems?.length) add(problems, 'references', 'Syntax problems in the .bib files', bib.syntaxProblems.map(p => `${p.at}: ${p.problem}`))
    } else notChecked.push('references: the bibliography could not be read')
    const errors = lint.filter(f => f.severity === 'error')
    const byRule = rule => errors.filter(f => f.rule === rule).map(f => `${f.file}:${f.line}${f.detail ? `: ${f.detail}` : ''}`)
    if (byRule('undefined-reference').length) add(problems, 'references', '\\ref without a \\label (shows ?? in the PDF)', byRule('undefined-reference'))
    if (byRule('missing-file').length) add(problems, 'references', 'Included files or figures that are not in the project', byRule('missing-file'))
    const other = errors.filter(f => !['undefined-reference', 'missing-file'].includes(f.rule))
    if (other.length) add(problems, 'latex', `${other.length} LaTeX error(s) such as unclosed environments or duplicate labels; lint_latex lists them`, other.map(f => `${f.file}:${f.line}: ${f.rule}`))
    if (problems.length + warnings.length === before) passed.push('references')
  }

  // --- Alt texts -------------------------------------------------------
  const altText = venue?.accessibility?.altText ?? 'recommended'
  if (altText !== 'none') {
    const imageCommands = new Set(['includegraphics', ...[...allDefinitions.values()].filter(d => /\\includegraphics/.test(d.body)).map(d => d.name)])
    const missing = []
    let images = 0
    for (const doc of docs) {
      const floats = environments(doc, '(?:figure|teaserfigure|wrapfigure|sidewaysfigure|marginfigure)\\*?')
      for (const u of uses(doc, imageCommands)) {
        images++
        const options = u.args.filter(a => a.open === '[').map(a => a.content).join(',')
        if (/(?:^|,)\s*alt\s*=/.test(options)) continue
        const float = floats.find(f => f.from < u.pos && u.pos < f.to)
        const area = float ? doc.code.slice(float.from, float.to) : ''
        if (/\\(?:Description|alt|alttext)\s*[[{]/.test(area)) continue
        const caption = /\\caption\s*(?:\[[^\]]*\])?\s*\{/.exec(area)
        const label = caption ? short(area.slice(caption.index + caption[0].length, caption.index + caption[0].length + 60)) : ''
        missing.push(where(doc, u.pos, label))
      }
    }
    const how =
      cls?.name === 'acmart' ? 'add \\Description{...} in the figure' : cls?.name === 'eusset' ? 'add alt={...} to \\includegraphics' : 'add alt={...} to \\includegraphics or \\Description{...} (acmart)'
    if (missing.length) add(altText === 'required' ? problems : warnings, 'alt-text', `${missing.length} of ${images} image(s) without a text alternative; ${how}`, missing)
    else passed.push('alt-text')
  }

  // --- AI statement ----------------------------------------------------
  if (venue?.checks?.aiStatement) {
    // A sentence that names AI and says how it was (not) used
    const mentioned = docs.some(d =>
      d.code
        .replace(/\\[A-Za-z@]+/g, ' ')
        .split(/(?<=[.!?])\s+/)
        .some(sentence => AI_MENTION.test(sentence) && /\b(?:used|use|using|helped|assisted|wrote|written|generated|drafted|prepared|translat\w*|edit\w*|no\b|not\b|genutzt|verwendet|eingesetzt)/i.test(sentence))
    )
    if (mentioned) passed.push('ai-statement')
    else add(problems, 'ai-statement', `${venue.name} asks for one or two sentences on whether and how AI tools were used; none found`)
  }

  return {
    summary: `${problems.length} problem(s), ${warnings.length} warning(s)`,
    words: counted,
    abstractWords: abstractWords ?? undefined,
    documentclass: cls ? `[${cls.options.join(',')}]{${cls.name}}` : undefined,
    problems,
    warnings,
    passed,
    notChecked,
  }
}
