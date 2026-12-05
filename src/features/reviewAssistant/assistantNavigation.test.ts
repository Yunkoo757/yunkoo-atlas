import assert from 'node:assert/strict'
import type { QuickNote } from '@/data/quickNotes'
import { requestedRecordRefs } from './contracts'
import {
  assistantLinksForAnswer, assistantNavigationRequestName, directAssistantNavigation, legacyAssistantReference,
  registerAssistantReference, resolveAssistantDestination, type AssistantNavigationReference,
} from './assistantNavigation'

const title = '道系技术10年交易语录与市场认知总结'
const original: QuickNote = {
  id: 'note original', title, contentHtml: '<p>道系技术隔离样例</p>', pinned: false,
  createdAt: '2026-11-08T08:00:00.000Z', updatedAt: '2026-11-08T09:00:00.000Z',
}
const similar = { ...original, id: 'second-note', title: '另一条记录', createdAt: '2026-11-09T08:00:00.000Z', updatedAt: '2026-11-09T08:00:00.000Z' }
const data = { quickNotes: [original, similar], backtestProjects: [], strategies: [], weeklyReviews: [] }
const proposal = { path: '/quick-notes', search: '', label: '打开随记库（道系技术 · 11月8日）' }

export function testLegacyNoteNavigationOpensExactRecordOrSearch() {
  for (const answer of [`**《${title}》**`, '打开这条随记']) {
    const legacy = legacyAssistantReference(proposal, answer, data)
    assert.deepEqual(legacy?.destination, { kind: 'note', id: original.id })
    assert.equal(assistantLinksForAnswer([legacy!], answer, data).links.get(title)?.href, '/notes/note%20original')
  }
  const ambiguous = legacyAssistantReference({ ...proposal, label: '打开随记库（道系技术）' }, '', data)!
  assert.equal(assistantLinksForAnswer([ambiguous], '', data).requested[0]?.href,
    '/notes?' + new URLSearchParams({ q: '道系技术' }))
  assert.equal(legacyAssistantReference({ ...proposal, path: 'https://example.org' }, title, data), undefined)
}

export function testAliasesRemainStableAndRemovedOrDuplicateTargetsStaySafe() {
  const refs: AssistantNavigationReference[] = []
  assert.equal(registerAssistantReference(refs, { kind: 'note', id: original.id }, title).reference, 'REF1')
  assert.equal(registerAssistantReference(refs, { kind: 'note', id: original.id }, title, true).reference, 'REF1')
  assert.equal(registerAssistantReference(refs, { kind: 'note', id: similar.id }, title).reference, 'REF2')
  const answer = assistantLinksForAnswer(refs, '[[REF1]]', data)
  assert.equal(answer.links.get(title), undefined)
  assert.equal(answer.links.get('[[REF1]]')?.href, '/notes/note%20original')
  assert.equal(answer.links.get('[[REF2]]')?.href, '/notes/second-note')
  assert.deepEqual(answer.requested, [])
  const removed = assistantLinksForAnswer([refs[0]], '[[REF1]]', { ...data, quickNotes: [] })
  assert.deepEqual(removed.links.get('[[REF1]]'), { label: title, href: undefined })
  assert.deepEqual(removed.requested, [])
}

export function testCanonicalRoutesAndExplicitReferences() {
  const resolveModule = (id: 'annual-review' | 'paper-trades' | 'live-history' | 'playbook' | 'trades', query?: string) =>
    resolveAssistantDestination({ kind: 'module', id, query }, data)?.href
  assert.equal(resolveModule('annual-review'), '/weekly-review?tab=year')
  assert.equal(resolveModule('paper-trades'), '/list?kind=paper')
  assert.equal(resolveModule('live-history'), '/list?liveStage=all')
  assert.equal(resolveModule('playbook'), '/settings/review-assistant?section=playbook')
  assert.equal(resolveModule('trades', 'href=https://example.org&status=win'), '/list?status=win')
  assert.equal(resolveModule('trades', 'strategyId=removed'), undefined)
  assert.equal(assistantNavigationRequestName(`请帮我打开《${title}》。`), title)
  assert.deepEqual(directAssistantNavigation(title, data)?.destination, { kind: 'note', id: original.id })
  assert.equal(directAssistantNavigation(title, { ...data, quickNotes: [original, { ...similar, title }] }), undefined)
  assert.deepEqual(requestedRecordRefs('连到 CASE-HISTORY-FOCUS、CASE-017、TRD-131 和 CAS-12。'),
    ['CASE-HISTORY-FOCUS', 'CASE-017', 'TRD-131', 'CAS-12'])
}
