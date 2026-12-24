import { test } from 'node:test'
import assert from 'node:assert/strict'
import { THEME_STYLE, themeHead } from '../src/theme.js'
import { layout } from '../src/adminPage.js'

const palettes = [...THEME_STYLE.matchAll(/color-scheme: (light|dark);([^}]*)\}/g)].map(m => ({
  name: m[1],
  ...Object.fromEntries([...m[2].matchAll(/--([\w-]+): (#[0-9a-f]{3,6});/g)].map(x => [x[1], x[2]])),
}))

function luminance(hex) {
  const full = hex.length === 4 ? hex.replace(/[0-9a-f]/g, '$&$&') : hex
  const [r, g, b] = [1, 3, 5].map(i => parseInt(full.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

test('text is readable in both palettes (WCAG AA, 4.5:1)', () => {
  assert.deepEqual(palettes.map(p => p.name), ['light', 'dark', 'dark'])
  assert.deepEqual(palettes[1], palettes[2])
  for (const p of palettes) {
    const pairs = [
      ...['surface', 'bg', 'hover', 'code', 'ok-bg', 'red-bg', 'amber-bg', 'blue-bg', 'red-soft', 'green-bg'].map(bg => ['text', bg]),
      ...['surface', 'bg', 'hover', 'red-soft'].map(bg => ['muted', bg]),
      ['link', 'surface'], ['link', 'bg'], ['link', 'blue-bg'], ['green', 'surface'], ['green', 'green-bg'],
      ['red', 'surface'], ['red', 'red-bg'], ['red', 'red-soft'], ['amber', 'amber-bg'], ['surface', 'text'],
    ]
    for (const [fg, bg] of pairs) assert.ok(contrast(p[fg], p[bg]) >= 4.5, `${p.name}: ${fg} on ${bg} ${contrast(p[fg], p[bg]).toFixed(2)}`)
    for (const bg of ['header', 'header-button', 'header-hover', 'button', 'button-hover']) assert.ok(contrast('#ffffff', p[bg]) >= 4.5, `${p.name}: white on ${bg} ${contrast('#ffffff', p[bg]).toFixed(2)}`)
  }
})

test('pages set the colours before painting and have the switch', () => {
  const html = layout({ title: 'x', admin: { email: 'a@x' }, nonce: 'n1', active: 'users', body: '' })
  assert.ok(html.indexOf(themeHead('n1')) < html.indexOf('<style'))
  assert.ok(html.includes('class="theme"'))
  // Two self-calling functions in a row need the semicolon between them
  assert.ok(!/\}\)\(\)\s*\(/.test(html))
  // No colours outside the palettes, except white on coloured areas
  assert.ok(!/(?<!&)#[0-9a-f]{3,6}\b/i.test(html.replace(THEME_STYLE, '').replace(/color: #fff/g, '')))
})
