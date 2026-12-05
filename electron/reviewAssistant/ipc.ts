import { app, ipcMain, safeStorage, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_DEEPSEEK_MODEL, REVIEW_ASSISTANT_CHANNELS as channel,
  type ReviewAssistantResponse, type ReviewAssistantSettings, type ReviewAssistantSettingsUpdate,
} from '../../src/features/reviewAssistant/contracts'
import { DEFAULT_DIAGNOSIS_PROMPTS, DIAGNOSIS_PROMPT_IDS, DIAGNOSIS_PROMPT_LIMIT, type ReviewAssistantPrompts } from '../../src/features/reviewAssistant/diagnosisPrompts'
import { writeFileAtomicallySync } from '../library/atomicFile'
import { createDeepSeekProvider, readDiagnosisEvidence } from './deepseek'
import { readReviewQuestion, reviewRequestId } from './questionWire'

interface StoredConfig { model: string; encryptedKey?: string; prompts?: Partial<ReviewAssistantPrompts> }
const validModel = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(value)
const supportsSystemStorage = process.platform === 'darwin' || process.platform === 'win32'

async function requireSystemStorage() {
  if (!supportsSystemStorage || !await safeStorage.isAsyncEncryptionAvailable()) {
    throw new Error('系统安全存储暂不可用。')
  }
}

function readConfig(file: string): StoredConfig {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoredConfig> | null
    if (!raw || !validModel(raw.model) ||
      (raw.encryptedKey !== undefined && (typeof raw.encryptedKey !== 'string' || raw.encryptedKey.length > 2048))) {
      throw new Error()
    }
    return { model: raw.model, ...(raw.encryptedKey ? { encryptedKey: raw.encryptedKey } : {}),
      ...(raw.prompts ? { prompts: readPrompts(raw.prompts, false) } : {}) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { model: DEFAULT_DEEPSEEK_MODEL }
    throw new Error('无法读取复盘助手设置。')
  }
}

function publicSettings(config: StoredConfig): ReviewAssistantSettings {
  return { model: config.model, configured: Boolean(config.encryptedKey), encryptionAvailable: supportsSystemStorage,
    prompts: { ...DEFAULT_DIAGNOSIS_PROMPTS, ...config.prompts } }
}

function readPrompts(input: unknown, requireAll: boolean): Partial<ReviewAssistantPrompts> {
  const raw = input as Partial<ReviewAssistantPrompts> | null
  const prompts: Partial<ReviewAssistantPrompts> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('提示词格式无效。')
  for (const id of DIAGNOSIS_PROMPT_IDS) {
    const value = raw[id]
    if (!requireAll && value === undefined) continue
    if (typeof value !== 'string' || !value.trim() || value.length > DIAGNOSIS_PROMPT_LIMIT) {
      throw new Error('每项提示词需填写，最多 2400 字。')
    }
    if (value !== DEFAULT_DIAGNOSIS_PROMPTS[id]) prompts[id] = value
  }
  return prompts
}

function readUpdate(input: unknown): ReviewAssistantSettingsUpdate {
  const raw = input as Partial<ReviewAssistantSettingsUpdate> | null
  if (!raw || !validModel(raw.model)) throw new Error('请输入有效的 DeepSeek 模型名称。')
  const kind = raw.credential?.kind
  if (kind === 'remove' || kind === 'keep') return { model: raw.model, credential: { kind } }
  const key = raw.credential?.kind === 'replace' ? raw.credential.apiKey : null
  if (typeof key !== 'string' || !/^[!-~]{8,256}$/.test(key)) throw new Error('请输入有效的 API 密钥。')
  return { model: raw.model, credential: { kind: 'replace', apiKey: key } }
}

export function registerReviewAssistantIpc(getMainWindow: () => BrowserWindow | null): void {
  const file = path.join(app.getPath('userData'), 'review-assistant.json')
  const provider = createDeepSeekProvider()
  let inFlight: object | null = null
  let activeQuestion: { id: string; controller: AbortController } | null = null

  const allowed = (event: IpcMainInvokeEvent) => {
    const window = getMainWindow()
    return Boolean(window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame)
  }
  const handle = <T>(name: string, op: (input: unknown) => T | Promise<T>) => {
    ipcMain.handle(name, async (event, input): Promise<ReviewAssistantResponse<T>> => {
      if (!allowed(event)) return { ok: false, error: '当前窗口不能访问复盘助手。' }
      try { return { ok: true, value: await op(input) } }
      catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : '复盘助手暂时不可用。' }
      }
    })
  }
  const useCredential = async <T>(run: (config: StoredConfig, key: string) => Promise<T>, owner: object = {}, signal?: AbortSignal) => {
    if (inFlight) throw new Error('DeepSeek 正在处理上一条请求。')
    const config = readConfig(file)
    if (!config.encryptedKey) throw new Error('请先在复盘助手设置中保存 DeepSeek 密钥。')
    inFlight = owner
    try {
      await requireSystemStorage()
      if (signal?.aborted) throw new Error('已取消本次提问。')
      let key: string
      try { ({ result: key } = await safeStorage.decryptStringAsync(Buffer.from(config.encryptedKey, 'base64'))) }
      catch { throw new Error('无法读取已保存的密钥，请检查系统安全存储或在设置中重新保存。') }
      if (signal?.aborted) throw new Error('已取消本次提问。')
      const latest = readConfig(file)
      if (latest.encryptedKey !== config.encryptedKey) throw new Error('模型密钥已变化，请重试。')
      return await run(latest, key)
    }
    finally { if (inFlight === owner) inFlight = null }
  }

  const saveConfig = (next: StoredConfig) => {
    try { writeFileAtomicallySync(file, JSON.stringify(next), 'utf8') }
    catch { throw new Error('无法保存复盘助手设置。') }
    return publicSettings(next)
  }
  handle(channel.settings, () => publicSettings(readConfig(file)))
  handle(channel.configure, async input => {
    const update = readUpdate(input)
    let replacement: string | undefined
    if (update.credential.kind === 'replace') {
      await requireSystemStorage()
      try { replacement = (await safeStorage.encryptStringAsync(update.credential.apiKey)).toString('base64') }
      catch { throw new Error('无法加密 API 密钥。') }
    }
    const current = readConfig(file)
    const next: StoredConfig = { model: update.model, prompts: current.prompts }
    if (replacement) next.encryptedKey = replacement
    else if (update.credential.kind === 'keep' && current.encryptedKey) next.encryptedKey = current.encryptedKey
    return saveConfig(next)
  })
  handle(channel.prompts, input => saveConfig({ ...readConfig(file), prompts: readPrompts(input, true) }))
  handle(channel.test, () => useCredential(async ({ model }, key) => {
    await provider.test(model, key)
    return { model }
  }))
  handle(channel.draft, input => {
    const evidence = readDiagnosisEvidence(input)
    return useCredential(({ model, prompts }, key) => provider.generate(model, key, evidence, prompts?.[evidence.type]))
  })
  handle(channel.ask, async input => {
    const question = readReviewQuestion(input, readDiagnosisEvidence)
    if (inFlight) throw new Error('DeepSeek 正在处理上一条请求。')
    const operation = { id: question.id, controller: new AbortController() }
    activeQuestion = operation
    try {
      return await useCredential(({ model, prompts }, key) => provider.ask(
        model, key, question, operation.controller.signal, prompts?.[question.prompt],
      ), operation, operation.controller.signal)
    } finally {
      if (activeQuestion === operation) activeQuestion = null
    }
  })
  handle(channel.cancel, id => {
    if (!reviewRequestId(id)) throw new Error('请求编号无效。')
    const operation = activeQuestion
    if (!operation || operation.id !== id) return false
    operation.controller.abort()
    if (inFlight === operation) inFlight = null
    activeQuestion = null
    return true
  })
}
