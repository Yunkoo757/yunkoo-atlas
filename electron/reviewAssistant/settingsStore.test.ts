import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_DIAGNOSIS_PROMPTS } from '../../src/features/reviewAssistant/diagnosisPrompts'
import { createAssistantSettingsStore } from './settingsStore'

async function withSettings(run: (file: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'atlas-assistant-settings-'))
  try { await run(join(root, 'review-assistant.json')) }
  finally { rmSync(root, { recursive: true, force: true }) }
}

const noKeychain = async () => { throw new Error('unexpected system storage access') }
const disk = (file: string) => JSON.parse(readFileSync(file, 'utf8'))

export async function testLocalAssistantCredentialSurvivesRestartAndIsNeverReturnedInSettings() {
  await withSettings(async file => {
    const first = createAssistantSettingsStore(file, noKeychain)
    const settings = first.configure({ model: 'deepseek-flash', credential: { kind: 'replace', apiKey: 'fake-local-key' } })
    assert.deepEqual(Object.keys(settings).sort(), ['configured', 'model', 'needsMigration', 'prompts'])
    assert.equal(settings.configured, true)
    assert.equal(settings.needsMigration, false)
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)

    const reopened = createAssistantSettingsStore(file, noKeychain)
    assert.equal((await reopened.resolveCredential()).key, 'fake-local-key')
    reopened.savePrompts({ ...DEFAULT_DIAGNOSIS_PROMPTS, 'weekly-trades': '自定义复盘提示' })
    assert.equal((await reopened.resolveCredential()).prompts?.['weekly-trades'], '自定义复盘提示')
    const history = createAssistantSettingsStore(file, noKeychain).settings()
    assert.deepEqual(history.previousPrompts, DEFAULT_DIAGNOSIS_PROMPTS)
    assert.deepEqual(reopened.savePrompts(history.previousPrompts).prompts, DEFAULT_DIAGNOSIS_PROMPTS)
    reopened.configure({ model: 'deepseek-flash', credential: { kind: 'remove' } })
    assert.equal(reopened.settings().configured, false)
    assert.equal(disk(file).localKey, undefined)
    assert.equal(disk(file).encryptedKey, undefined)
  })
}

export async function testLegacyAssistantCredentialMigratesOnceWithoutDroppingSettings() {
  await withSettings(async file => {
    writeFileSync(file, JSON.stringify({ model: 'deepseek-flash', encryptedKey: 'old-cipher' }))
    let finish!: (key: string) => void
    let reads = 0
    const store = createAssistantSettingsStore(file, ciphertext => {
      reads++
      assert.equal(ciphertext, 'old-cipher')
      return new Promise(resolve => { finish = resolve })
    })
    assert.equal(store.settings().needsMigration, true)
    assert.equal(reads, 0)
    const pending = store.resolveCredential()
    store.configure({ model: 'deepseek-chat', credential: { kind: 'keep' } })
    store.savePrompts({ ...DEFAULT_DIAGNOSIS_PROMPTS, 'weekly-trades': '迁移期间修改的提示词' })
    finish('legacy-test-key')
    const resolved = await pending
    assert.equal(resolved.key, 'legacy-test-key')
    assert.equal(resolved.model, 'deepseek-chat')
    assert.equal(resolved.prompts?.['weekly-trades'], '迁移期间修改的提示词')
    assert.equal(store.settings().needsMigration, false)
    assert.equal(disk(file).encryptedKey, 'old-cipher')
    assert.equal(reads, 1)
    assert.equal((await createAssistantSettingsStore(file, noKeychain).resolveCredential()).key, 'legacy-test-key')
  })
}

export async function testDeniedLegacyAccessKeepsCredentialAndManualReplacementNeedsNoKeychain() {
  await withSettings(async file => {
    writeFileSync(file, JSON.stringify({ model: 'deepseek-flash', encryptedKey: 'old-cipher' }))
    const store = createAssistantSettingsStore(file, async () => { throw new Error('denied') })
    await assert.rejects(store.resolveCredential(), /denied/)
    assert.equal(store.settings().needsMigration, true)
    assert.equal(disk(file).encryptedKey, 'old-cipher')
    store.configure({ model: 'deepseek-flash', credential: { kind: 'replace', apiKey: 'new-test-key' } })
    assert.equal((await store.resolveCredential()).key, 'new-test-key')
    assert.equal(disk(file).encryptedKey, undefined)
  })
}

export async function testLegacyMigrationCannotOverwriteCredentialChangedWhileWaiting() {
  await withSettings(async file => {
    writeFileSync(file, JSON.stringify({ model: 'deepseek-flash', encryptedKey: 'old-cipher' }))
    let finish!: (key: string) => void
    const store = createAssistantSettingsStore(file, () => new Promise(resolve => { finish = resolve }))
    const pending = store.resolveCredential()
    store.configure({ model: 'deepseek-flash', credential: { kind: 'remove' } })
    finish('old-test-key')
    await assert.rejects(pending, /密钥已变化/)
    assert.equal(store.settings().configured, false)
  })
}

export async function testCustomBaseUrlVisionAndPlaybookPersistSafely() {
  await withSettings(async file => {
    const store = createAssistantSettingsStore(file, noKeychain)
    assert.throws(() => store.configure({
      model: 'gpt-4o',
      baseUrl: 'http://evil.example.com/v1',
      credential: { kind: 'replace', apiKey: 'sk-test-123456' },
    }), /仅支持 https/)

    const saved = store.configure({
      model: 'google/gemini-2.5-flash',
      baseUrl: 'https://openrouter.ai/api/v1/',
      visionEnabled: true,
      credential: { kind: 'replace', apiKey: 'sk-or-test-123456' },
    })
    assert.equal(saved.baseUrl, 'https://openrouter.ai/api/v1')
    assert.equal(saved.visionEnabled, true)

    const withPlaybook = store.savePlaybook('只做结构确认后的顺势单，连亏 2 笔停做。')
    assert.equal(withPlaybook.playbook, '只做结构确认后的顺势单，连亏 2 笔停做。')
    assert.throws(() => store.savePlaybook('此设置已过期', ''), /手册已变化/)
    assert.equal(store.settings().playbook, withPlaybook.playbook)

    const reopened = createAssistantSettingsStore(file, noKeychain)
    const resolved = await reopened.resolveCredential()
    assert.equal(resolved.baseUrl, 'https://openrouter.ai/api/v1')
    assert.equal(resolved.visionEnabled, true)
    assert.equal(resolved.playbook, '只做结构确认后的顺势单，连亏 2 笔停做。')
  })
}
