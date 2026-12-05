import assert from 'node:assert/strict'
import { createCredentialSession } from './credentialSession'

export async function testCredentialSessionSharesPendingAndSuccessfulReads() {
  const decryptions: string[] = []
  let unlock!: (key: string) => void
  const session = createCredentialSession(ciphertext => {
    decryptions.push(ciphertext)
    return new Promise(resolve => { unlock = resolve })
  })
  const request = session.read('ciphertext')
  assert.equal(session.read('ciphertext'), request)
  unlock('test-key')
  assert.equal(await request, 'test-key')
  assert.equal(await session.read('ciphertext'), 'test-key')
  assert.deepEqual(decryptions, ['ciphertext'])
}

export async function testCredentialSessionRetriesDenialAndInvalidatesOnCredentialChanges() {
  let calls = 0
  const session = createCredentialSession(async () => {
    calls += 1
    if (calls === 1) throw new Error('denied')
    return 'decrypted-key'
  })
  await assert.rejects(session.read('old'), /denied/)
  assert.equal(await session.read('old'), 'decrypted-key')
  session.retain('new')
  assert.equal(await session.read('new'), 'decrypted-key')
  assert.equal(calls, 3)
  session.retain(undefined)
  assert.equal(await session.read('new'), 'decrypted-key')
  assert.equal(calls, 4)
}

export async function testOldDecryptionFailureCannotDiscardAReplacement() {
  let rejectOld!: (error: Error) => void
  const session = createCredentialSession(ciphertext => ciphertext === 'previous'
    ? new Promise((_, reject) => { rejectOld = reject })
    : Promise.resolve('new-test-key'))
  const old = session.read('previous')
  session.retain('replacement')
  const replacement = session.read('replacement')
  rejectOld(new Error('cancelled'))
  await assert.rejects(old, /cancelled/)
  assert.equal(session.read('replacement'), replacement)
  assert.equal(await replacement, 'new-test-key')
}
