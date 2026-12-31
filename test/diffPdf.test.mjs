// create_diff_pdf: versions by number or label, latexdiff on both sides,
// and the compile of the marked-up document in a folder of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { collectTools } from './helpers.mjs'
import { CompileStore } from '../src/compileStore.js'
import { DIFF_COMPILE_DIR, DIFF_FILE, diffStoreKey, registerDiffPdfTools, resolveVersion } from '../src/diffPdfTools.js'
import { countChanges, latexdiffArgs, latexdiffWarnings, runLatexdiff } from '../src/latexdiff.js'

const LATEXDIFF = process.env.LATEXDIFF || 'latexdiff'
let hasLatexdiff = true
try {
  execFileSync(LATEXDIFF, ['--version'], { stdio: 'ignore' })
} catch {
  hasLatexdiff = false
}
const needsLatexdiff = hasLatexdiff ? {} : { skip: 'latexdiff not installed (scripts/install-latexdiff.sh)' }

const labels = [
  { comment: 'Submitted', version: 12, user_id: 'u' },
  { comment: 'submitted', version: 30, user_id: 'u' },
  { comment: 'First draft', version: 4, user_id: 'u' },
]

test('versions by number, "v12" or label; the newest of labels with the same name', () => {
  assert.deepEqual(resolveVersion(7, labels), { version: 7, description: 'v7' })
  assert.equal(resolveVersion('v15', labels).version, 15)
  assert.equal(resolveVersion(' 15 ', labels).version, 15)
  assert.deepEqual(resolveVersion('SUBMITTED', labels), { version: 30, description: 'v30 (label "submitted")' })
  assert.equal(resolveVersion('first draft', labels).version, 4)
  assert.throws(() => resolveVersion('final', labels), /No version is labelled "final".*"Submitted", "submitted", "First draft"/)
  assert.throws(() => resolveVersion('final', []), /has no labels/)
})

test('styles and the safer second attempt', () => {
  assert.deepEqual(latexdiffArgs(), ['--flatten', '--encoding=utf8', '--type=UNDERLINE'])
  assert.deepEqual(latexdiffArgs({ style: 'color', safer: true }), [
    '--flatten', '--encoding=utf8', '--type=CFONT', '--math-markup=whole', '--graphics-markup=none',
  ])
  assert.throws(() => latexdiffArgs({ style: 'bold' }), /Unknown style/)
})

test('changes are counted and only useful warnings passed on', () => {
  assert.deepEqual(countChanges('a \\DIFaddbegin x\\DIFaddend \\DIFdelbegin y\\DIFdelend \\DIFaddbegin z\\DIFaddend'), { added: 2, deleted: 1 })
  const stderr = [
    "Can't exec \"kpsewhich\": No such file or directory at /usr/local/bin/latexdiff line 1506.",
    'WARNING: listings package not detected. Disabling mark-up in verbatim environments ',
    'WARNING: Could not find included file /tmp/latexdiff-x/new/chapters/gone.tex. I will continue but not expand |\\input{chapters/gone}|',
    'WARNING: Could not find included file /tmp/latexdiff-x/new/chapters/gone.tex. I will continue but not expand |\\input{chapters/gone}|',
  ].join('\n')
  assert.deepEqual(latexdiffWarnings(stderr, '/tmp/latexdiff-x'), [
    'WARNING: Could not find included file chapters/gone.tex (newer version). I will continue but not expand |\\input{chapters/gone}|',
  ])
})

const MAIN_OLD = '\\documentclass{article}\n\\begin{document}\nHello world.\n\\input{sections/intro}\n\\end{document}\n'
const MAIN_NEW = '\\documentclass{article}\n\\begin{document}\nHello there, world.\n\\input{sections/intro}\n\\end{document}\n'
const INTRO_OLD = 'The intro says little.\n'
const INTRO_NEW = 'The intro says a lot more now.\n'

test('latexdiff marks changes in the main file and in \\input files', needsLatexdiff, async () => {
  const { tex, warnings } = await runLatexdiff({
    command: LATEXDIFF,
    oldFiles: new Map([['main.tex', MAIN_OLD], ['sections/intro.tex', INTRO_OLD]]),
    newFiles: new Map([['main.tex', MAIN_NEW], ['sections/intro.tex', INTRO_NEW]]),
    mainPath: 'main.tex',
  })
  assert.match(tex, /\\DIFadd\{there, ?\}/)
  assert.match(tex, /\\DIFdel\{little\}/)
  assert.doesNotMatch(tex, /\\input\{sections\/intro\}/)
  assert.deepEqual(warnings, [])
})

test('a main file in a folder still finds \\input files from the top folder, as LaTeX on Overleaf does', needsLatexdiff, async () => {
  const { tex } = await runLatexdiff({
    command: LATEXDIFF,
    oldFiles: new Map([['paper/main.tex', MAIN_OLD], ['sections/intro.tex', INTRO_OLD]]),
    newFiles: new Map([['paper/main.tex', MAIN_NEW], ['sections/intro.tex', INTRO_NEW]]),
    mainPath: 'paper/main.tex',
  })
  assert.match(tex, /\\DIFadd\{a lot more now\}/)
})

test('a main file missing on one side is reported', async () => {
  await assert.rejects(
    runLatexdiff({ command: LATEXDIFF, oldFiles: new Map(), newFiles: new Map([['main.tex', 'x']]), mainPath: 'main.tex' }),
    /did not exist in the older version/
  )
})

function fakeOverleaf({ pdfOnAttempt = 1, projectLabels = labels, failLog = '! Undefined control sequence.\nl.5 \\DIFadd' } = {}) {
  const calls = { compiles: [], puts: [] }
  const snapshots = {
    12: [
      { path: 'main.tex', content: MAIN_OLD },
      { path: 'sections/intro.tex', hash: 'introhash' },
      { path: 'old-figure.png', hash: 'oldfig' },
      { path: 'logo.png', hash: 'logo-old' },
    ],
    20: [
      { path: 'main.tex', content: MAIN_NEW },
      { path: 'sections/intro.tex', hash: 'intronew' },
      { path: 'logo.png', hash: 'logo-new' },
    ],
  }
  const overleaf = {
    calls,
    userId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
    getProject: async (ref, { write } = {}) => {
      calls.write = write
      return { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', name: 'Paper', compiler: 'pdflatex' }
    },
    flushHistory: async () => {},
    getHistoryLabels: async () => projectLabels,
    getSnapshot: async (project, version) => {
      if (!snapshots[version]) throw new Error(`no version ${version}`)
      return snapshots[version]
    },
    getHistoryBlob: async (project, hash) => Buffer.from({ introhash: INTRO_OLD, intronew: INTRO_NEW }[hash]),
    blobUrl: async (project, hash) => `http://filestore/${hash}`,
    rootDocPath: () => 'main.tex',
    compileOptions: () => ({ compiler: 'pdflatex', timeout: 60, draft: false, syncType: 'full', flags: [] }),
    buildCompileRequest: async () => ({
      rootResourcePath: 'main.tex',
      usedCompiler: 'pdflatex',
      request: {
        compile: {
          options: { compiler: 'pdflatex', timeout: 60, draft: false, syncType: 'full', flags: [] },
          rootResourcePath: 'main.tex',
          resources: [
            { path: 'main.tex', content: MAIN_NEW },
            { path: 'sections/intro.tex', content: INTRO_NEW },
            { path: 'logo.png', url: 'http://filestore/logo-new' },
          ],
        },
      },
    }),
    sendCompile: async (projectId, request, { dir }) => {
      calls.compiles.push({ request, dir })
      const ok = calls.compiles.length >= pdfOnAttempt
      return {
        status: ok ? 'success' : 'failure',
        error: null,
        logText: ok ? '' : failLog,
        outputFiles: ok ? [{ path: 'output.pdf', urlPath: '/project/x/user/y/build/1/output/output.pdf' }] : [],
      }
    },
    fetchOutput: async () => new Response(Buffer.from('%PDF-1.5 fake')),
    putContents: async (projectId, path, body) => calls.puts.push({ path, body }),
  }
  return overleaf
}

const config = { latexdiffCommand: LATEXDIFF, publicUrl: 'https://tex.example', token: 't'.repeat(32) }

test('the current content against a label: compiled in its own folder with the old figure', needsLatexdiff, async () => {
  const overleaf = fakeOverleaf({ projectLabels: [{ comment: 'Submitted', version: 12 }] })
  const compiles = new CompileStore()
  const call = collectTools(server => registerDiffPdfTools(server, overleaf, config, compiles))
  const result = await call('create_diff_pdf', { project: 'Paper', from: 'submitted' })
  assert.equal(result.from, 'v12 (label "Submitted")')
  assert.deepEqual(result.changes, { added: 2, deleted: 1 })
  assert.equal(result.to, 'current content')
  assert.equal(result.status, 'success')
  assert.match(result.pdf, /^https:\/\/tex\.example\/mcp\/download\/b{24}\/changes\.pdf\?/)
  assert.equal(overleaf.calls.write, false)
  assert.deepEqual(overleaf.calls.compiles[0].request.compile.resources.map(r => r.path), ['main.tex', 'sections/intro.tex', 'logo.png', 'old-figure.png', DIFF_FILE])
})

test('two versions by number: resources, folder, stored result and saving in the project', needsLatexdiff, async () => {
  const overleaf = fakeOverleaf()
  const compiles = new CompileStore()
  const call = collectTools(server => registerDiffPdfTools(server, overleaf, config, compiles))
  const result = await call('create_diff_pdf', { project: 'Paper', from: 12, to: 'v20', style: 'color', save_as: 'review/changes.pdf' })
  assert.equal(result.from, 'v12')
  assert.equal(result.to, 'v20')
  assert.ok(result.changes.added >= 2 && result.changes.deleted >= 1, JSON.stringify(result.changes))
  assert.equal(result.savedAs, 'review/changes.pdf')
  assert.equal(overleaf.calls.write, true)

  const [{ request, dir }] = overleaf.calls.compiles
  assert.equal(dir, DIFF_COMPILE_DIR)
  assert.equal(request.compile.rootResourcePath, DIFF_FILE)
  const paths = request.compile.resources.map(r => r.path)
  assert.deepEqual(paths, ['main.tex', 'sections/intro.tex', 'logo.png', 'old-figure.png', DIFF_FILE])
  assert.equal(request.compile.resources.find(r => r.path === 'logo.png').url, 'http://filestore/logo-new')
  const diff = request.compile.resources.at(-1).content
  assert.match(diff, /\\DIFadd\{there, ?\}/)
  assert.match(diff, /\\DIFadd\{a lot more now\}/, 'unchanged files of a version come as blobs')
  assert.deepEqual(result.latexdiffWarnings, undefined)
  assert.match(diff, /\\RequirePackage\{color\}/)

  assert.equal((await compiles.get(diffStoreKey('bbbbbbbbbbbbbbbbbbbbbbbb'))).pdfUrlPath, '/project/x/user/y/build/1/output/output.pdf')
  assert.equal(await compiles.get('bbbbbbbbbbbbbbbbbbbbbbbb'), null, 'the normal compile is left alone')
  assert.equal(overleaf.calls.puts[0].path, 'review/changes.pdf')
  assert.match(overleaf.calls.puts[0].body.toString(), /^%PDF/)
})

test('when the marked-up document does not compile, it is made again with safer markup', needsLatexdiff, async () => {
  const overleaf = fakeOverleaf({ pdfOnAttempt: 2 })
  const call = collectTools(server => registerDiffPdfTools(server, overleaf, config, new CompileStore()))
  const result = await call('create_diff_pdf', { project: 'Paper', from: 12 })
  assert.equal(overleaf.calls.compiles.length, 2)
  assert.match(result.note, /did not compile/)
  assert.ok(result.pdf)
})

test('when neither attempt compiles, the errors come back and nothing is saved', needsLatexdiff, async () => {
  const overleaf = fakeOverleaf({ pdfOnAttempt: 99 })
  const call = collectTools(server => registerDiffPdfTools(server, overleaf, config, new CompileStore()))
  const result = await call('create_diff_pdf', { project: 'Paper', from: 12, save_as: 'changes.pdf' })
  assert.equal(result.status, 'failure')
  assert.equal(result.pdf, undefined)
  assert.equal(result.errors.length, 1)
  assert.match(result.hint, /style "color"/)
  assert.equal(overleaf.calls.puts.length, 0)
})

test('wrong inputs are refused before anything is compiled', async () => {
  const overleaf = fakeOverleaf()
  const call = collectTools(server => registerDiffPdfTools(server, overleaf, config, new CompileStore()))
  await assert.rejects(call('create_diff_pdf', { project: 'Paper', from: 12, save_as: 'changes.tex' }), /must end in \.pdf/)
  await assert.rejects(call('create_diff_pdf', { project: 'Paper', from: 'Final' }), /No version is labelled/)
  await assert.rejects(call('create_diff_pdf', { project: 'Paper', from: 12, to: 20, root_file: 'other.tex' }), /other\.tex did not exist at v12/)
  assert.equal(overleaf.calls.compiles.length, 0)
})

test('without ulem in the TeX Live, the second attempt uses colours', needsLatexdiff, async () => {
  const overleaf = fakeOverleaf({ pdfOnAttempt: 2, failLog: "! LaTeX Error: File `ulem.sty' not found." })
  const call = collectTools(server => registerDiffPdfTools(server, overleaf, config, new CompileStore()))
  const result = await call('create_diff_pdf', { project: 'Paper', from: 12 })
  assert.equal(result.style, 'color')
  assert.match(result.note, /no ulem package/)
  assert.doesNotMatch(overleaf.calls.compiles[1].request.compile.resources.at(-1).content, /ulem/)
})
