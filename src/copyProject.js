// Copying a project's files and settings into a new project.

import { OverleafError } from './overleaf.js'

/**
 * Make a project called name with everything in source, owned by the user of
 * overleaf. Access to source must have been checked.
 */
export async function copyProject(overleaf, source, name) {
  const entries = overleaf.tree(source).filter(e => e.type !== 'folder')
  const mainPath = overleaf.rootDocPath(source)
  const id = await overleaf.createProject(name.trim())
  let copied = 0
  const skipped = []
  for (const entry of entries) {
    try {
      await overleaf.putContents(id, entry.path, await overleaf.readEntry(source, entry))
      copied++
    } catch (err) {
      if (!(err instanceof OverleafError)) throw err
      skipped.push(`${entry.path}: ${err.message}`)
    }
  }
  const copy = await overleaf.getProject(id)
  if (mainPath && overleaf.findEntry(copy, mainPath)) await overleaf.setMainDocument(copy, mainPath)
  await overleaf.copyProjectSettings(source, id)
  return { id, name: copy.name, copiedFiles: copied, mainDocument: mainPath, skipped: skipped.length ? skipped : undefined }
}
