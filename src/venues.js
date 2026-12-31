// Conference profiles: rules (length, format, anonymity), how papers are
// reviewed and how they are usually written. One JSON file per venue in
// src/venues; VENUES_DIR can point to a folder with more or newer profiles
// (a file with the same id replaces the one shipped here).

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OverleafError } from './overleaf.js'

const BUILT_IN = fileURLToPath(new URL('./venues/', import.meta.url))
// Profiles older than this are reported as possibly out of date
const STALE_DAYS = 180

function readDir(dir, into) {
  let names
  try {
    names = readdirSync(dir).filter(n => n.endsWith('.json')).sort()
  } catch (err) {
    if (dir === BUILT_IN) throw err
    console.error(`VENUES_DIR ${dir}: ${err.message}`)
    return
  }
  for (const name of names) {
    try {
      const profile = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      if (!profile.id || !profile.name) throw new Error('needs id and name')
      into.set(String(profile.id).toLowerCase(), profile)
    } catch (err) {
      console.error(`Venue profile ${join(dir, name)}: ${err.message}`)
    }
  }
}

let cache = null

/** All profiles by id; dirs for tests. */
export function loadVenues({ dirs } = {}) {
  const list = dirs || [BUILT_IN, process.env.VENUES_DIR].filter(Boolean)
  const venues = new Map()
  for (const dir of list) readDir(dir, venues)
  return venues
}

function venues() {
  if (!cache) cache = loadVenues()
  return cache
}

export function resetVenues(map = null) {
  cache = map
}

/** Short entries for a list. */
export function listVenues() {
  return [...venues().values()]
    .map(v => ({ id: v.id, name: v.name, series: v.series, year: v.year, track: v.track, checked: v.checked }))
    .sort((a, b) => String(a.series).localeCompare(String(b.series)) || (b.year || 0) - (a.year || 0))
}

/**
 * A profile by id, or by series ("CHI", "chi 2027"): the newest year of
 * that series, or the one of the given year.
 */
export function getVenue(ref) {
  const all = venues()
  const key = String(ref || '').trim().toLowerCase()
  if (all.has(key)) return all.get(key)
  const m = key.match(/^(.*?)[\s'’_-]*(\d{2}|\d{4})?$/)
  const series = m?.[1].replace(/[\s_-]+/g, ' ').trim()
  const year = m?.[2] ? Number(m[2].length === 2 ? `20${m[2]}` : m[2]) : null
  const fits = [...all.values()]
    .filter(v => String(v.series || '').toLowerCase() === series && (!year || v.year === year))
    .sort((a, b) => (b.year || 0) - (a.year || 0))
  if (fits.length) return fits[0]
  const known = listVenues().map(v => v.id).join(', ')
  throw new OverleafError(`No conference profile "${ref}". Known: ${known || 'none'}`)
}

/** Hints on how far to trust a profile. */
export function venueCaveats(venue, now = new Date()) {
  const out = []
  const checked = venue.checked ? new Date(venue.checked) : null
  if (!checked || Number.isNaN(checked.getTime())) out.push('The profile does not say when it was last checked.')
  else if ((now - checked) / 86400000 > STALE_DAYS) out.push(`Last checked ${venue.checked}; rules change every year, check the sources.`)
  if (venue.unconfirmed?.length) {
    out.push(`Not confirmed by the official call (from earlier years, the authors' projects or experience): ${venue.unconfirmed.join(', ')}.`)
  }
  return out
}
