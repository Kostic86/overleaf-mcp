// End-to-end smoke test against a running overleaf-mcp server.
//
// Usage:
//   MCP_URL=https://mcp.example.org/mcp MCP_TOKEN=... node scripts/smoke-test.mjs
//
// Creates a project called "overleaf-mcp smoke test <timestamp>", works on it
// and leaves it in place so you can look at it in Overleaf. Delete it there
// afterwards.

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const url = process.env.MCP_URL || 'http://127.0.0.1:8090/mcp'

// Fetch a signed download link from the server under test rather than via
// PUBLIC_URL, which may not be routed yet (reverse proxy not set up).
function fetchLink(href) {
  const link = new URL(href)
  return fetch(new URL(link.pathname + link.search, url))
}
const token = process.env.MCP_TOKEN
if (!token) {
  console.error('Set MCP_TOKEN')
  process.exit(1)
}

const client = new Client({ name: 'overleaf-mcp-smoke-test', version: '0.1.0' })
await client.connect(
  new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  })
)

let failures = 0
function check(name, condition, detail = '') {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${name}${detail ? ` – ${detail}` : ''}`)
  if (!condition) failures++
}

async function call(name, args) {
  const result = await client.callTool({ name, arguments: args })
  const textPart = result.content.find(c => c.type === 'text')?.text ?? ''
  let json = null
  try {
    json = JSON.parse(textPart)
  } catch {}
  return { result, text: textPart, json, isError: Boolean(result.isError) }
}

const { tools } = await client.listTools()
check('tools listed', tools.length >= 12, tools.map(t => t.name).join(', '))

const name = `overleaf-mcp smoke test ${new Date().toISOString().slice(0, 19)}`
const created = await call('create_project', {
  name,
  main_tex: [
    '\\documentclass{article}',
    '\\begin{document}',
    'Hello from MCP.',
    '\\end{document}',
  ].join('\n'),
})
check('create_project sets main.tex as main document', !created.isError && created.json?.mainDocument === 'main.tex', created.text.slice(0, 200))
const project = created.json.id

const files = await call('list_files', { project })
check('list_files shows main.tex', files.json?.entries.some(e => e.path === 'main.tex'), files.json?.mainDocument)

const wrote = await call('write_file', {
  project,
  path: 'sections/intro.tex',
  content: '\\section{Intro}\nThis section was written by the smoke test.\n',
})
check('write_file creates nested file', !wrote.isError, wrote.text)

const edited = await call('edit_file', {
  project,
  path: 'main.tex',
  edits: [{ old_text: 'Hello from MCP.', new_text: 'Hello from MCP.\n\\input{sections/intro}' }],
})
check('edit_file', !edited.isError, edited.text)

const ambiguous = await call('edit_file', {
  project,
  path: 'main.tex',
  edits: [{ old_text: '\\', new_text: '' }],
})
check('edit_file refuses ambiguous old_text', ambiguous.isError, ambiguous.text)

// Edits at the same moment all read the same version; each must survive
// (they are merged like keystrokes, not written over each other)
await call('write_file', {
  project,
  path: 'concurrent.tex',
  content: Array.from({ length: 6 }, (_, i) => `Line ${i}.`).join('\n') + '\n',
})
await Promise.all(
  Array.from({ length: 6 }, (_, i) =>
    call('edit_file', { project, path: 'concurrent.tex', edits: [{ old_text: `Line ${i}.`, new_text: `Line ${i} edited.` }] })
  )
)
const concurrent = await call('read_file', { project, path: 'concurrent.tex' })
const lost = Array.from({ length: 6 }, (_, i) => i).filter(i => !concurrent.text.includes(`Line ${i} edited.`))
check('simultaneous edit_file calls all arrive', lost.length === 0, lost.length ? `lost: ${lost.join(', ')}` : '')

const read = await call('read_file', { project, path: 'main.tex', line_numbers: true })
check('read_file sees edit', read.text.includes('\\input{sections/intro}'))

const search = await call('search_project', { project, pattern: 'smoke test' })
check('search_project', search.text.includes('sections/intro.tex:2:'), search.text)

const compiled = await call('compile', { project })
check('compile succeeds', compiled.json?.status === 'success', `status ${compiled.json?.status}, ${JSON.stringify(compiled.json?.counts)}`)
if (compiled.json?.pdf?.startsWith('http')) {
  const pdf = await fetchLink(compiled.json.pdf)
  const bytes = Buffer.from(await pdf.arrayBuffer())
  check('PDF download link works', pdf.ok && bytes.subarray(0, 5).toString() === '%PDF-', `${bytes.length} bytes`)
}

await call('edit_file', {
  project,
  path: 'sections/intro.tex',
  edits: [{ old_text: 'This section', new_text: '\\undefinedmacro This section' }],
})
const broken = await call('compile', { project })
check(
  'compile reports error with file and line',
  broken.json?.errors?.some(e => e.file === 'sections/intro.tex' && e.line === 2),
  JSON.stringify(broken.json?.errors?.[0])
)

const log = await call('get_compile_log', { project, filter: 'Undefined control sequence' })
check('get_compile_log', log.text.includes('Undefined control sequence'))

// 1x1 transparent PNG
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const uploaded = await call('upload_file', { project, path: 'figures/dot.png', content_base64: png })
check('upload_file', !uploaded.isError, uploaded.text)
const image = await call('read_file', { project, path: 'figures/dot.png' })
check('read_file returns image', image.result.content.some(c => c.type === 'image'))

const ignored = await call('write_file', { project, path: 'build/notes.aux', content: 'x' })
check('ignored file names are reported', ignored.isError, ignored.text.slice(0, 80))

await call('write_file', { project, path: 'smoke.bib', content: '@article{known, author={A}, title={T}, journal={J}, year=2020}\n' })
await call('write_file', { project, path: 'sections/refs.tex', content: 'See \\cite{known} and \\cite{unknown} in Figure~\\ref{nowhere}.\n' })
const bibliography = await call('check_bibliography', { project })
check(
  'check_bibliography finds the missing entry',
  bibliography.json?.undefinedCitations?.map(c => c.key).join() === 'unknown',
  JSON.stringify(bibliography.json?.undefinedCitations)
)
const lint = await call('lint_latex', { project, severity: 'error' })
check('lint_latex finds the missing label', lint.text.includes('sections/refs.tex:1: nowhere'))

const deleted = await call('delete_file', { project, path: 'figures/dot.png' })
check('delete_file', !deleted.isError, deleted.text)

const zipLink = await call('get_download_link', { project, kind: 'zip' })
if (zipLink.text.startsWith('http')) {
  const zip = await fetchLink(zipLink.text)
  const bytes = Buffer.from(await zip.arrayBuffer())
  check('ZIP download link works', zip.ok && bytes.subarray(0, 2).toString() === 'PK', `${bytes.length} bytes`)
}

const listed = await call('list_projects', { query: 'smoke test' })
check('list_projects finds the project', listed.json?.some(p => p.id === project))

await client.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
console.log(`Project "${name}" (${project}) was left in place.`)
process.exit(failures ? 1 : 0)
