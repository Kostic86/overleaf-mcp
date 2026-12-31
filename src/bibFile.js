// Finding a project's .bib file and appending entries to it.

import { OverleafError, normalisePath } from './overleaf.js'

/** The .bib file to write to: { path, entry, doc, content }; it may not exist yet. */
export async function openBibFile(overleaf, project, bibFile) {
  let path = bibFile ? normalisePath(bibFile) : null
  if (!path) {
    const bibs = overleaf.tree(project).filter(e => e.type === 'doc' && e.path.endsWith('.bib'))
    if (bibs.length > 1) {
      throw new OverleafError(`The project has several .bib files (${bibs.map(b => b.path).join(', ')}); choose one with bib_file`)
    }
    path = bibs[0]?.path || 'references.bib'
  }
  if (!path.endsWith('.bib')) throw new OverleafError('bib_file must end in .bib')
  const entry = overleaf.findEntry(project, path)
  if (entry && entry.type !== 'doc') throw new OverleafError(`${path} is not a text file`)
  const doc = entry ? await overleaf.getDoc(project._id.toString(), entry.id) : null
  return { path, entry, doc, content: doc ? doc.lines.join('\n') : '' }
}

/** Append formatted entries, or create the file with them. */
export async function appendEntries(overleaf, project, bib, entries) {
  if (!entries.length) return
  const start = bib.content.trimEnd()
  const content = (start ? `${start}\n\n` : '') + entries.join('\n\n') + '\n'
  const projectId = project._id.toString()
  if (bib.doc) {
    const trackChanges = overleaf.wantsTrackChanges(project)
    await overleaf.changeDocText(projectId, bib.entry.id, bib.doc, content, null, { trackChanges })
  } else await overleaf.putContents(projectId, bib.path, Buffer.from(content, 'utf8'))
}

export function citeHint(bib, keys) {
  if (!keys.length) return undefined
  return `Cite with \\cite{${keys.join(',')}}. Make sure the document loads ${bib.path} (\\bibliography or \\addbibresource).`
}
