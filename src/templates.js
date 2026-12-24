// Projects that admins offer as templates. Everybody on the server can start
// a new project from one, without having access to the template itself. A
// template is an ordinary project: changing it changes what new copies get.

import { ObjectId } from 'mongodb'
import { OverleafError } from './overleaf.js'

const COLLECTION = 'mcpTemplates'
export const MAX_TITLE = 100
export const MAX_DESCRIPTION = 500

const clean = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)

export class TemplateStore {
  constructor(db) {
    this.templates = db.collection(COLLECTION)
    this.projects = db.collection('projects')
  }

  /** Offer a project, or change its title and description. */
  async save(projectId, { title, description, admin }) {
    const _id = new ObjectId(String(projectId))
    const project = await this.projects.findOne({ _id }, { projection: { name: 1, owner_ref: 1 } })
    if (!project) return null
    const values = { title: clean(title, MAX_TITLE) || project.name, description: clean(description, MAX_DESCRIPTION) }
    await this.templates.updateOne(
      { _id },
      { $set: values, $setOnInsert: { addedAt: new Date(), addedBy: admin._id } },
      { upsert: true }
    )
    return { ...values, project }
  }

  async remove(projectId) {
    return this.templates.findOneAndDelete({ _id: new ObjectId(String(projectId)) })
  }

  /** All templates by title: { id, title, description, addedAt, project }; project is null once deleted. */
  async list() {
    const templates = await this.templates.find({}).toArray()
    const projects = await this.projects
      .find({ _id: { $in: templates.map(x => x._id) } }, { projection: { name: 1, owner_ref: 1, lastUpdated: 1 } })
      .toArray()
    const byId = new Map(projects.map(p => [String(p._id), p]))
    return templates
      .map(x => ({ id: String(x._id), title: x.title, description: x.description, addedAt: x.addedAt, project: byId.get(String(x._id)) || null }))
      .sort((a, b) => a.title.localeCompare(b.title))
  }

  /** The project behind a template, by title or id, for copying it. */
  async open(ref) {
    const available = (await this.list()).filter(x => x.project)
    const wanted = String(ref).trim().toLowerCase()
    const byTitle = available.filter(x => x.title.toLowerCase() === wanted)
    if (byTitle.length > 1) throw new OverleafError(`Several templates are called "${ref}". Use the id from list_templates.`)
    const found = available.find(x => x.id === wanted) || byTitle[0]
    if (!found) {
      const names = available.map(x => x.title).join(', ')
      throw new OverleafError(`Template not found: ${ref}. ${names ? `Available: ${names}` : 'This server has no templates.'}`)
    }
    return this.projects.findOne({ _id: new ObjectId(found.id) })
  }
}
