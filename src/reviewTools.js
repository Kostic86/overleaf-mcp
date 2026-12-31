// Review mode: the assistant reads a paper as a reviewer and leaves comments
// at passages, without changing the text. This server has no model of its
// own: the tool hands the assistant the project's outline, the venue's
// profile (how it reviews, how its papers are written) and the procedure.

import { z } from 'zod'
import { handle, projectArg, text } from './tools.js'
import { venueCaveats } from './venues.js'

const FOCUS = ['all', 'argument', 'method', 'related_work', 'writing', 'format']

const NOT_CONFIRMED =
  ' _(not confirmed for this year: from earlier calls or experience. Judge by it, but never cite it to the authors as a rule of the venue)_'

/** A note when the profile marks this field, or one above it, as unconfirmed. */
function mark(profile, field) {
  const hit = (profile.unconfirmed ?? []).some(name => field === name || field.startsWith(`${name}.`))
  return hit ? NOT_CONFIRMED : ''
}

function list(items, format = String) {
  return (items ?? []).filter(Boolean).map(item => `- ${format(item)}`).join('\n')
}

function section(title, lines) {
  const body = lines.filter(Boolean).join('\n').trim()
  return body ? `### ${title}\n${body}\n` : ''
}

const amount = value => (Array.isArray(value) ? value.join('–') : value)

/** What the reviewer needs to know about the venue, from its profile. */
export function venueBrief(profile, caveats = []) {
  const { review = {}, writing = {}, length = {}, anonymity = {}, format = {}, accessibility = {}, checks = {} } = profile
  const unit = length.unit ?? ''
  const lengthParts = [
    (length.min != null || length.max != null) && `${amount(length.min) ?? '…'} to ${amount(length.max) ?? '…'} ${unit}`,
    length.recommended != null && `recommended ${amount(length.recommended)} ${unit}`,
    length.hardMax != null && `at most ${amount(length.hardMax)} ${unit}`,
  ].filter(Boolean)
  return [
    `## Venue: ${profile.name}${profile.track ? ` (${profile.track})` : ''}`,
    list([profile.checked && `Profile checked on ${profile.checked}.`, ...caveats]) + '\n',
    section(`How it reviews${mark(profile, 'review')}`, [
      review.process,
      list(review.notes),
      review.criteria?.length &&
        `Criteria${mark(profile, 'review.criteria')}, judge each:\n${list(review.criteria, c => `**${c.name}**: ${c.question}`)}`,
      review.deskReject?.length && `Desk rejection${mark(profile, 'review.deskReject')} (check these first):\n${list(review.deskReject)}`,
    ]),
    section(`How its papers are written${mark(profile, 'writing')}`, [
      writing.basis,
      writing.structure?.length &&
        `Typical structure${mark(profile, 'writing.structure')}:\n${list(writing.structure, s => `${s.part}${s.share ? ` (${s.share})` : ''}${s.purpose ? `: ${s.purpose}` : ''}`)}`,
      writing.contributionTypes?.length &&
        `Contribution types: ${writing.contributionTypes.join(', ')}. Say which one the paper claims and judge it by that type.`,
      writing.style?.length && `Style${mark(profile, 'writing.style')}:\n${list(writing.style)}`,
      writing.pitfalls?.length && `Common weaknesses${mark(profile, 'writing.pitfalls')}:\n${list(writing.pitfalls)}`,
    ]),
    section('Form (check_submission checks most of it mechanically)', [
      list([
        lengthParts.length &&
          `Length${mark(profile, 'length')}: ${lengthParts.join(', ')}${length.excludes?.length ? ` (not counted: ${length.excludes.join(', ')})` : ''}`,
        length.abstractMax != null && `Abstract: at most ${length.abstractMax} words${mark(profile, 'length.abstractMax')}`,
        ...(length.notes ?? []),
        anonymity.required &&
          `Anonymous submission${anonymity.mode ? ` (${anonymity.mode})` : ''}${mark(profile, 'anonymity.required')}`,
        ...(anonymity.rules ?? []),
        format.documentclass &&
          `Document class ${format.documentclass}${format.options?.length ? ` [${format.options.join(',')}]` : ''}${format.columns ? `, ${format.columns} column(s)` : ''}${mark(profile, 'format')}`,
        ...(format.notes ?? []),
        accessibility.altText && `Figures need alt text${mark(profile, 'accessibility')}`,
        ...(accessibility.notes ?? []),
        checks.aiStatement && 'The venue asks for a statement on the use of AI: say so if it is missing.',
      ]),
    ]),
    profile.sources?.length ? `Sources of the profile: ${profile.sources.map(s => s.url).join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

function procedure({ focus, hasVenue, prefix }) {
  const only = focus === 'all' ? '' : ` Concentrate on ${focus.replace('_', ' ')}; mention other problems only when they are serious.`
  return `## How to review

You are a reviewer, not a co-author.${only}

1. Do not change the text: no edit_file, write_file or other tool that changes files, even for typos.
2. Call list_comments first, so you do not repeat what is already there; answer existing comments only when asked.
3. Read the whole paper: the main document and every file it includes, the bibliography too${hasVenue ? '' : ', and judge it by the standards of its field'}. Call word_count when length matters.
   Judge what reviewers will see: compile and look at the PDF with view_pdf before you call something missing or visible. A class option may hide what the source still contains (with anonymous, author names in \\author are not in the PDF). check_submission checks length, template and anonymity mechanically; take its findings rather than guessing.
4. For each problem call add_comment once, on the shortest passage that shows it (a phrase or a sentence, quoted exactly as read_file shows it; give line when the quote occurs more than once). One problem per comment.
5. Start each comment with "${prefix}" and a weight: [major] for what a reviewer would reject the paper for, [minor] for what weakens it, [note] for wording and small things. Say what is wrong, why it matters${hasVenue ? ' for this venue' : ''}, and what would fix it. Write in the language of the paper.
6. Do not comment on every sentence: a real review has a handful of major points and some minor ones.
7. At the end, write a short report in the chat of this conversation (not in Overleaf), as a reviewer would: summary of the paper, strengths, major and minor points with their places${hasVenue ? ', a judgement against each criterion of the venue, and a recommendation' : ', and a recommendation'}. Post it to the project chat with post_chat_message only when the user asks.
8. The comments appear under the name of the account this server works for; the prefix shows that an AI assistant wrote them.`
}

export function registerReviewTools(server, overleaf, { getVenue }) {
  server.registerTool(
    'start_review',
    {
      title: 'Review a paper',
      description:
        'Start a review of a paper in the way of a conference or journal reviewer. Returns the procedure, the files of the ' +
        'project and, with venue, how that venue reviews and how its papers are typically written. Then read the paper ' +
        'and attach comments with add_comment; the text itself is never changed. venue is a profile id or series, ' +
        'e.g. "CHI" (newest year), "cscw-2027"; venue_profile lists them.',
      inputSchema: {
        project: projectArg,
        venue: z.string().optional().describe('Venue profile (id or series) to review against'),
        focus: z.enum(FOCUS).optional().describe('What to look at; default all'),
        prefix: z.string().max(40).optional().describe('Start of every comment, default "AI review:"'),
      },
      annotations: { readOnlyHint: true },
    },
    handle(async ({ project: ref, venue, focus = 'all', prefix = 'AI review:' }) => {
      const project = await overleaf.getProject(ref)
      const profile = venue ? await getVenue(venue) : null
      const projectId = project._id.toString()
      const files = []
      for (const entry of overleaf.tree(project)) {
        if (entry.type === 'folder') continue
        if (entry.type !== 'doc') {
          files.push(`- ${entry.path}`)
          continue
        }
        const lines = (await overleaf.getDocText(projectId, entry.id)).split('\n').length
        files.push(`- ${entry.path} (${lines} lines)`)
      }
      const canComment = overleaf.config.trackChanges && ['owner', 'readAndWrite', 'review'].includes(project._access)
      return text(
        [
          `# Review of "${project.name}"`,
          `Main document: ${overleaf.rootDocPath(project) ?? 'not set'}`,
          `Files:\n${files.join('\n')}`,
          canComment
            ? ''
            : '**Comments cannot be added here** (no comment rights or no track changes on this server): give the review in the chat of this conversation, with file and line for each point.',
          profile ? venueBrief(profile, venueCaveats(profile)) : 'No venue given: judge by the standards of the field. Ask the user for the venue when the paper is meant for one.',
          procedure({ focus, hasVenue: Boolean(profile), prefix }),
        ]
          .filter(Boolean)
          .join('\n\n')
      )
    })
  )
}
