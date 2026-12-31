// Tracked changes: when a change is marked, and that it is never silently unmarked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ObjectId } from 'mongodb'
import { Overleaf } from '../src/overleaf.js'

function setup(trackChanges = true) {
  const view = new Overleaf({ mongoUrl: 'mongodb://127.0.0.1:1/x', trackChanges }).forUser(new ObjectId())
  const wants = (state, requested) => view.wantsTrackChanges({ track_changes: state }, requested)
  return { view, me: view.userId.toString(), wants }
}

test('without the option the mode set in the editor counts', () => {
  const { me, wants } = setup()
  assert.equal(wants({ [me]: true }), true)
  assert.equal(wants(true), true)
  assert.equal(wants({ [me]: false }), false)
  assert.equal(wants({ [new ObjectId()]: true }), false, "someone else's mode")
  assert.equal(wants(undefined), false)
})

test('the option overrides the mode in both directions', () => {
  const { me, wants } = setup()
  assert.equal(wants(undefined, true), true)
  assert.equal(wants({ [me]: true }, false), false)
})

test('a server without track changes refuses the request, and ignores a leftover mode', () => {
  const { me, wants } = setup(false)
  assert.throws(() => wants(undefined, true), /not set up on this server/)
  assert.equal(wants({ [me]: true }), false)
})

test('a tracked change never falls back to writing the whole document', async () => {
  const { view } = setup()
  view.setDocText = async () => assert.fail('written without marking')
  view.submitTextOp = async (...args) => assert.equal(args[5], true)
  const doc = { lines: ['a'], version: 1 }
  assert.equal(await view.changeDocText('p', 'd', doc, 'b', null, { trackChanges: true }), 'ot')
  await assert.rejects(
    view.changeDocText('p', 'd', { ...doc, type: 'history-ot' }, 'b', null, { trackChanges: true }),
    /Nothing was changed/
  )
})
