// Shared by the tests of the MCP tools.

/** Just enough of Overleaf for the tools, on a map of path → text. */
export function fakeOverleaf(docs) {
  return {
    docs,
    getProject: async () => ({ _id: 'p1', name: 'P' }),
    rootDocPath: () => 'main.tex',
    tree: () => Object.keys(docs).map(path => ({ type: 'doc', path, id: path })),
    getDocText: async (_, id) => docs[id],
    getDoc: async (_, id) => ({ lines: docs[id].split('\n'), version: 1 }),
    wantsTrackChanges: () => false,
    changeDocText: async (_, id, doc, text) => { docs[id] = text },
  }
}

export function collectTools(register) {
  const tools = new Map()
  register({ registerTool: (name, def, handler) => tools.set(name, handler) })
  return async (name, args) => {
    const result = await tools.get(name)(args)
    const text = result.content[0].text
    if (result.isError) throw new Error(text)
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
}
