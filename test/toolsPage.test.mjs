import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkBibliography } from '../src/bibCheck.js'
import { RULES, lintLatex } from '../src/latexLint.js'
import { bibliographyResults, lintResults, toolbox } from '../src/toolsPage.js'
import { offeredAreas, pageHeader } from '../src/header.js'
import { withLanguage } from '../src/i18n.js'

test('toolbox calls handlers and turns error results into errors', async () => {
  const call = toolbox(server => {
    server.registerTool('ok', {}, async args => ({ content: [{ text: JSON.stringify({ got: args.x }) }] }))
    server.registerTool('plain', {}, async () => ({ content: [{ text: 'just text' }] }))
    server.registerTool('bad', {}, async () => ({ isError: true, content: [{ text: 'No access' }] }))
  })
  assert.deepEqual(await call('ok', { x: 1 }), { got: 1 })
  assert.equal(await call('plain', {}), 'just text')
  await assert.rejects(call('bad', {}), /No access/)
})

test('bibliographyResults shows every kind of finding, escaped', () => {
  const report = checkBibliography([
    { path: 'a.tex', text: '\\cite{x<b>}\\cite{Smith}\\bibliography{r,lost}' },
    { path: 'r.bib', text: '@article{smith, author={A}, title={One long title}, year=2020, doi={10.1/x}}\n@article{other, author={A}, title={One long title}, journal={J}, year=2020, doi={10.1/x}}\n@artcle{z, title={T}\n year=2}' },
  ])
  const html = bibliographyResults(report)
  for (const text of ['Zitate ohne Eintrag', 'Fehlende Literaturdateien', 'Schreibfehler', 'Wahrscheinlich dasselbe Werk', 'Fehlende Angaben', 'Unbekannte Eintragsarten', 'Nie zitiert']) assert.ok(html.includes(text), text)
  assert.ok(html.includes('journal oder journaltitle'))
  assert.ok(html.includes('gemeint vielleicht <code>smith</code>'))
  assert.ok(!html.includes('x<b>'))
  const clean = checkBibliography([{ path: 'a.tex', text: '\\cite{a}\\bibliography{r}' }, { path: 'r.bib', text: '@misc{a, title={T}}' }])
  assert.ok(bibliographyResults(clean).includes('Keine Probleme gefunden'))
  assert.ok(bibliographyResults(checkBibliography([{ path: 'a.tex', text: 'x' }])).includes('weder Zitate noch'))
})

test('lintResults has a text for every rule and shortens long lists', () => {
  for (const [rule, [severity]] of Object.entries(RULES)) {
    const html = lintResults([{ rule, severity, file: 'a.tex', line: 3, detail: '<i>' }], 1)
    assert.ok(!html.includes(rule), rule)
    assert.ok(html.includes('a.tex:3') && html.includes('&lt;i&gt;'))
  }
  const many = lintLatex([{ path: 'a.tex', text: 'x ... y\n'.repeat(60) }])
  const html = withLanguage('en', () => lintResults(many, 1))
  assert.equal(html.match(/<li>/g).length, 50)
  assert.ok(html.includes('and 10 more') && html.includes('Three dots'))
})

test('the header offers only the areas that are turned on', () => {
  const tabs = (config, user) => [...pageHeader({ area: 'keys', name: 'x', areas: offeredAreas(config, user) }).matchAll(/href="(\/mcp\/[a-z/]+)"/g)].map(m => m[1])
  assert.deepEqual(tabs({}, { isAdmin: true }), ['/mcp/tools', '/mcp/keys', '/mcp/admin/users'])
  assert.deepEqual(tabs({}, {}), ['/mcp/tools', '/mcp/keys'])
  assert.deepEqual(tabs({ webTools: false }, {}), [])
  assert.deepEqual(tabs({ adminPage: false, userKeys: false }, { isAdmin: true }), [])
})

test('visitors who are not logged in go to GUEST_URL from the menu entry only', async () => {
  const { requireOverleafUser } = await import('../src/keysPage.js')
  const run = async (guest, path, method = 'GET') => {
    let target = null
    let passed = false
    const res = { redirect: (code, url) => { target = url }, status: () => ({ send: () => { target = 401 } }) }
    await requireOverleafUser({}, null, '/mcp/tools', guest)({ method, path, headers: {} }, res, () => { passed = true })
    assert.equal(passed, false)
    return target
  }
  assert.equal(await run('https://info.example.org/', '/'), 'https://info.example.org/')
  assert.equal(await run('https://info.example.org/', '/bib'), '/login?redir=%2Fmcp%2Ftools')
  assert.equal(await run('https://info.example.org/', '/', 'POST'), 401)
  assert.equal(await run(null, '/'), '/login?redir=%2Fmcp%2Ftools')
})
