// Review mode: what start_review hands the assistant.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OverleafError } from '../src/overleaf.js'
import { registerReviewTools, venueBrief } from '../src/reviewTools.js'
import { collectTools } from './helpers.mjs'
import { venueCaveats } from '../src/venues.js'

const PROFILE = {
  id: 'chi-2027-papers',
  name: 'CHI 2027 Papers',
  checked: '2026-12-31',
  checks: { aiStatement: true, avoidCommands: [] },
  unconfirmed: ['writing.structure', 'anonymity'],
  length: { unit: 'words', min: null, max: null, recommended: [5000, 8000], hardMax: 12000, excludes: ['references'], abstractMax: 150, notes: [] },
  anonymity: { required: true, mode: 'double-blind', classOptions: ['anonymous', 'review'], rules: ['No self-identifying links'] },
  format: { documentclass: 'acmart', options: ['manuscript', 'review', 'anonymous'], columns: 1, notes: [] },
  accessibility: { altText: true, notes: [] },
  review: {
    process: 'Two rounds with revise and resubmit.',
    criteria: [{ name: 'Significance', question: 'Does it matter to HCI?' }],
    deskReject: ['Over length'],
    notes: [],
  },
  writing: {
    basis: 'From reading accepted papers.',
    structure: [{ part: 'Introduction', share: '10%', purpose: 'Problem and contribution' }],
    contributionTypes: ['Empirical study', 'Artifact'],
    style: ['First person plural'],
    pitfalls: ['Implications for design as an afterthought'],
  },
  sources: [{ url: 'https://chi2027.acm.org/', about: 'Call' }],
}

function setup({ access = 'owner', trackChanges = true } = {}) {
  const overleaf = {
    config: { trackChanges },
    getProject: async () => ({ _id: 'p1', name: 'Paper', _access: access }),
    tree: () => [
      { type: 'folder', path: 'sections' },
      { type: 'doc', path: 'main.tex', id: 'd1' },
      { type: 'file', path: 'fig.png', id: 'f1' },
    ],
    rootDocPath: () => 'main.tex',
    getDocText: async () => 'a\nb\nc',
  }
  const getVenue = ref => {
    if (ref !== 'CHI') throw new OverleafError(`Unknown venue: ${ref}`)
    return PROFILE
  }
  return collectTools(server => registerReviewTools(server, overleaf, { getVenue }))
}

test('without a venue: files, procedure, and the advice to ask for one', async () => {
  const brief = await setup()('start_review', { project: 'Paper' })
  assert.match(brief, /Main document: main\.tex/)
  assert.match(brief, /- main\.tex \(3 lines\)\n- fig\.png/)
  assert.match(brief, /Do not change the text/)
  assert.match(brief, /view_pdf before you call something missing/)
  assert.match(brief, /"AI review:"/)
  assert.match(brief, /No venue given/)
  assert.doesNotMatch(brief, /cannot be added/)
})

test('with a venue: review criteria, writing conventions with caveat, form', async () => {
  const brief = await setup()('start_review', { project: 'Paper', venue: 'CHI', prefix: 'KI-Gutachten:', focus: 'method' })
  assert.match(brief, /## Venue: CHI 2027 Papers/)
  assert.match(brief, /\*\*Significance\*\*: Does it matter to HCI\?/)
  assert.match(brief, /Desk rejection[^\n]*\n- Over length/)
  assert.match(brief, /Introduction \(10%\): Problem and contribution/)
  assert.match(brief, /Contribution types: Empirical study, Artifact/)
  assert.match(brief, /Length: recommended 5000–8000 words, at most 12000 words \(not counted: references\)/)
  assert.match(brief, /Abstract: at most 150 words\n/)
  assert.match(brief, /Anonymous submission \(double-blind\) _\(not confirmed/)
  assert.match(brief, /statement on the use of AI/)
  assert.match(brief, /"KI-Gutachten:"/)
  assert.match(brief, /Concentrate on method/)
  // Only what the profile marks is flagged: the structure, not the style or the review criteria
  assert.match(brief, /Typical structure _\(not confirmed[^\n]*never cite it/)
  assert.doesNotMatch(brief, /(Style|Criteria|How it reviews|How its papers are written) _\(not confirmed/)
})

test('an unknown venue is refused; no comment rights are said plainly', async () => {
  await assert.rejects(setup()('start_review', { project: 'Paper', venue: 'NOPE' }), /Unknown venue/)
  assert.match(await setup({ access: 'readOnly' })('start_review', { project: 'Paper' }), /Comments cannot be added here/)
  assert.match(await setup({ trackChanges: false })('start_review', { project: 'Paper' }), /Comments cannot be added here/)
})

test('venueBrief leaves out what the profile does not know', () => {
  const profile = { name: 'X', review: {}, writing: {} }
  const brief = venueBrief(profile, venueCaveats(profile))
  assert.match(brief, /does not say when it was last checked/)
  assert.doesNotMatch(brief, /undefined|null|### /)
})

test('the shipped profiles render completely', async () => {
  const { listVenues, getVenue, venueCaveats } = await import('../src/venues.js')
  const ids = listVenues().map(v => v.id)
  assert.ok(ids.length >= 3, ids.join(', '))
  for (const id of ids) {
    const profile = getVenue(id)
    const brief = venueBrief(profile, venueCaveats(profile, new Date('2027-01-01')))
    assert.doesNotMatch(brief, /undefined|null|\[object|NaN/, id)
    assert.match(brief, /### How it reviews/, id)
    assert.match(brief, /### How its papers are written/, id)
    for (const field of profile.unconfirmed ?? []) {
      if (/^(review|writing)/.test(field)) assert.match(brief, /not confirmed for this year/, `${id}: ${field}`)
    }
  }
})
