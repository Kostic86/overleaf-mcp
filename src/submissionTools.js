// MCP tools for conference profiles and the check before submitting.

import { z } from 'zod'
import { handle, projectArg, text } from './tools.js'
import { isLatexPath } from './latexText.js'
import { lintLatex } from './latexLint.js'
import { checkBibliography } from './bibCheck.js'
import { bibliographyPaths, readDocs } from './referenceTools.js'
import { checkSubmission } from './submissionCheck.js'
import { getVenue, listVenues, venueCaveats } from './venues.js'

const MEMBER_FIELDS = ['owner_ref', 'collaberator_refs', 'reviewer_refs', 'readOnly_refs']

const venueArg = z
  .string()
  .describe('Conference profile: an id from venue_profile (e.g. "chi-2027-papers") or a series ("CHI", "CSCW 2027", "ICRS")')

/** Profile with hints on how far to trust it. */
function venueSummary(venue) {
  return { id: venue.id, name: venue.name, checked: venue.checked, sources: venue.sources?.map(s => s.url), caveats: venueCaveats(venue) }
}

export function registerSubmissionTools(server, overleaf) {
  server.registerTool(
    'venue_profile',
    {
      title: 'Conference profile',
      description:
        'What a conference expects: dates, template and class options, length, anonymity rules, accessibility, how ' +
        'papers are reviewed (process, criteria, desk-reject reasons) and how papers there are usually written ' +
        '(structure, style, pitfalls), each with sources and the date it was checked. Without venue: the list of ' +
        'profiles. Use it before reviewing or revising a paper for a venue. Rules change every year: say so when a ' +
        'profile is old, and treat fields listed in "unconfirmed" as unverified; "writing" holds conventions, not rules.',
      inputSchema: { venue: venueArg.optional() },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ venue }) => {
      if (!venue) return text({ venues: listVenues(), note: 'Call again with venue set to an id for the whole profile.' })
      const profile = getVenue(venue)
      return text({ ...profile, caveats: venueCaveats(profile) })
    })
  )

  server.registerTool(
    'check_submission',
    {
      title: 'Check before submitting',
      description:
        'Check a paper before submitting it, in one pass and without compiling: length (Overleaf word count against ' +
        "the venue's limit, abstract length), template and class options, anonymity (author names, class option, " +
        'names of project members in the text, first-person self-citations, revealing links, e-mails, ' +
        'acknowledgments, PDF metadata), open items (\\todo, placeholders, TODO, ??, missing figures), references ' +
        '(citations without entry, \\ref without \\label, missing files, incomplete entries) and alt texts of ' +
        'figures. With venue, the rules of that conference profile apply (see venue_profile); without it, generic ' +
        'checks only. "problems" must be fixed, "warnings" need a look. Things a program cannot judge are listed ' +
        'under notChecked: look at those yourself before saying the paper is ready.',
      inputSchema: {
        project: projectArg,
        venue: venueArg.optional(),
        anonymous: z.boolean().optional().describe('Check anonymity even without a venue, or skip it (false)'),
        max_words: z.number().int().positive().optional().describe("Word limit instead of the venue's"),
        min_words: z.number().int().positive().optional().describe("Minimum instead of the venue's"),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, venue: venueRef, anonymous, max_words: maxWords, min_words: minWords }) => {
      const venue = venueRef ? getVenue(venueRef) : null
      const project = await overleaf.getProject(ref)
      const files = await readDocs(overleaf, project, bibliographyPaths)
      const paths = overleaf.tree(project).filter(e => e.type !== 'folder').map(e => e.path)
      const mainPath = overleaf.rootDocPath(project)
      let words
      try {
        const c = await overleaf.wordCount(project)
        words = { textWords: c.textWords || 0, headWords: c.headWords || 0, outside: c.outside || 0 }
      } catch (err) {
        words = { error: err.message }
      }
      const latex = files.filter(f => isLatexPath(f.path))
      const lint = lintLatex(latex, { paths, mainPath, severity: 'error' })
      let bib = null
      try {
        bib = checkBibliography(files, { mainPath })
      } catch {
        bib = null
      }
      const ids = MEMBER_FIELDS.flatMap(f => (Array.isArray(project[f]) ? project[f] : project[f] ? [project[f]] : []))
      const people = [...(await overleaf.getUsersById(ids)).values()]
      const result = checkSubmission({ files: latex, paths, mainPath, venue, words, lint, bib, people, options: { anonymous, maxWords, minWords } })
      return text({ project: project.name, venue: venue ? venueSummary(venue) : 'none (generic checks; pass venue for its rules)', ...result })
    })
  )
}
