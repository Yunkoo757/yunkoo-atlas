import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFeedbackMemoryStore } from './feedbackMemoryStore'

export function testFeedbackMemorySurvivesRestartAndRejectsStaleLibraryOrRevision() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'atlas-feedback-store-'))
  try {
    const target = { libraryId: 'fixture', libraryPath: path.join(directory, 'first') }
    const separateTarget = { ...target, libraryPath: path.join(directory, 'second') }
    const store = createFeedbackMemoryStore(path.join(directory, 'profile'))
    const request = { kind: 'create', draft: { text: '先报实际止损，再报计划止损。', scope: { kind: 'symbol', symbol: 'eurusd' }, sourceRef: 'TRD-9911' } }
    const saved = store.change(target, 'opening-1', 'opening-1', request).item
    assert.equal(saved.revision, 1)
    assert.deepEqual(saved.scope, { kind: 'symbol', symbol: 'EURUSD' })
    assert.deepEqual(store.change(target, 'opening-1', 'opening-1', request).items, [saved])

    const restarted = createFeedbackMemoryStore(path.join(directory, 'profile'))
    assert.deepEqual(restarted.list(target, 'opening-2').items, [saved])
    assert.deepEqual(restarted.list(separateTarget, 'opening-3').items, [])
    assert.throws(() => restarted.change(separateTarget, 'opening-3', 'opening-2', request), /资料库已切换/)
    assert.throws(() => restarted.change(target, 'opening-2', 'opening-1', request), /资料库已切换/)

    const updated = restarted.change(target, 'opening-2', 'opening-2', {
      kind: 'edit', id: saved.id, revision: saved.revision, text: '先报计划止损，再报实际止损。',
    }).item
    assert.equal(updated.revision, 2)
    assert.equal(updated.sourceRef, saved.sourceRef)
    assert.throws(() => restarted.change(target, 'opening-2', 'opening-2', {
      kind: 'status', id: saved.id, revision: saved.revision, active: false,
    }), /记忆已变化/)
    restarted.change(target, 'opening-2', 'opening-2', { kind: 'status', id: updated.id, revision: updated.revision, active: false })
    const archived = createFeedbackMemoryStore(path.join(directory, 'profile')).list(target, 'opening-4').items[0]
    assert.deepEqual(archived, { ...updated, active: false, revision: 3 })
    assert.equal(restarted.change(target, 'opening-4', 'opening-4', {
      kind: 'status', id: archived.id, revision: archived.revision, active: true,
    }).item.active, true)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
