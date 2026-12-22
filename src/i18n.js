// Language of the web pages: German or English.
//
// The German text in the source is the key; src/i18n.en.js maps it to
// English. Each request runs in the language its browser asks for
// (Accept-Language), unless UI_LANGUAGE forces one. Outside a request (tests,
// logs) t() returns the German text unchanged.
//
// t('Gültig bis {date}', { date }) fills in {placeholders}. Values are
// inserted as they are, so escape them first where they go into HTML.
// N('…') only marks text that is translated later with t(), e.g. labels in
// constants defined outside a request.

import { AsyncLocalStorage } from 'node:async_hooks'
import { EN } from './i18n.en.js'

export const LANGUAGES = ['de', 'en']
const FALLBACK = 'en'

const current = new AsyncLocalStorage()
const normalize = text => String(text).replace(/\s+/g, ' ').trim()
const english = new Map(Object.entries(EN).map(([de, en]) => [normalize(de), en]))

export function lang() {
  return current.getStore() || 'de'
}

/** Locale for dates and numbers. */
export function locale() {
  return lang() === 'en' ? 'en-GB' : 'de-DE'
}

export function t(text, values) {
  let result = lang() === 'en' ? english.get(normalize(text)) ?? text : text
  if (values) {
    result = result.replace(/\{(\w+)\}/g, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match))
  }
  return result
}

export const N = text => text

export function hasEnglish(text) {
  return english.has(normalize(text))
}

/** Run fn with the given page language. */
export function withLanguage(language, fn) {
  return current.run(language, fn)
}

/** UI_LANGUAGE: auto (default), de or en. */
export function languageSetting(value) {
  if (value === undefined || value === '') return 'auto'
  const setting = String(value).toLowerCase()
  if (setting !== 'auto' && !LANGUAGES.includes(setting)) {
    throw new Error('UI_LANGUAGE must be auto, de or en')
  }
  return setting
}

/** The best of our languages for an Accept-Language header; English if none fits. */
export function pickLanguage(acceptLanguage, setting = 'auto') {
  if (setting !== 'auto') return setting
  const wanted = String(acceptLanguage || '')
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';')
      const q = params.map(p => p.trim()).find(p => p.startsWith('q='))
      return { tag: tag.trim().toLowerCase(), q: q ? Number(q.slice(2)) : 1, index }
    })
    .filter(x => x.tag && x.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
  for (const { tag } of wanted) {
    const primary = tag.split('-')[0]
    if (LANGUAGES.includes(primary)) return primary
  }
  return FALLBACK
}

/** Express middleware: the rest of the request runs in the browser's language. */
export function languageMiddleware(setting = 'auto') {
  return (req, res, next) => {
    if (setting === 'auto') res.vary('Accept-Language')
    current.run(pickLanguage(req.headers['accept-language'], setting), next)
  }
}
