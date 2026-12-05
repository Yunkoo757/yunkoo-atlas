import { readFileSync } from 'node:fs'
import { DEFAULT_DEEPSEEK_MODEL, type ReviewAssistantSettings, type ReviewAssistantSettingsUpdate } from '../../src/features/reviewAssistant/contracts'
import { DEFAULT_DIAGNOSIS_PROMPTS, DIAGNOSIS_PROMPT_IDS, DIAGNOSIS_PROMPT_LIMIT, type ReviewAssistantPrompts } from '../../src/features/reviewAssistant/diagnosisPrompts'
import { writeFileAtomicallySync } from '../library/atomicFile'
import { createCredentialSession } from './credentialSession'

interface StoredConfig { model: string; localKey?: string; encryptedKey?: string; prompts?: Partial<ReviewAssistantPrompts> }
const validModel = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(value)
const validKey = (value: unknown): value is string => typeof value === 'string' && /^[!-~]{8,256}$/.test(value)

function readConfig(file: string): StoredConfig {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoredConfig> | null
    if (!raw || !validModel(raw.model) || (raw.localKey !== undefined && !validKey(raw.localKey)) ||
      (raw.encryptedKey !== undefined && (typeof raw.encryptedKey !== 'string' || raw.encryptedKey.length > 2048))) {
      throw new Error()
    }
    return { model: raw.model, ...(raw.localKey ? { localKey: raw.localKey } : {}),
      ...(raw.encryptedKey ? { encryptedKey: raw.encryptedKey } : {}),
      ...(raw.prompts ? { prompts: readPrompts(raw.prompts, false) } : {}) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { model: DEFAULT_DEEPSEEK_MODEL }
    throw new Error('无法读取复盘助手设置。')
  }
}

function publicSettings(config: StoredConfig): ReviewAssistantSettings {
  return { model: config.model, configured: Boolean(config.localKey || config.encryptedKey),
    needsMigration: !config.localKey && Boolean(config.encryptedKey),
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
  if (!validKey(key)) throw new Error('请输入有效的 API 密钥。')
  return { model: raw.model, credential: { kind: 'replace', apiKey: key } }
}

export function createAssistantSettingsStore(file: string, readLegacyKey: (ciphertext: string) => Promise<string>) {
  const legacy = createCredentialSession(readLegacyKey)
  const read = () => readConfig(file)
  const save = (next: StoredConfig) => {
    try { writeFileAtomicallySync(file, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 }) }
    catch { throw new Error('无法保存复盘助手设置。') }
    legacy.retain(next.localKey ? undefined : next.encryptedKey)
    return publicSettings(next)
  }

  const configure = (input: unknown) => {
    const { model, credential } = readUpdate(input)
    const current = read()
    if (credential.kind === 'keep') return save({ ...current, model })
    return save({ model, prompts: current.prompts,
      ...(credential.kind === 'replace' ? { localKey: credential.apiKey } : {}) })
  }

  const resolveCredential = async (signal?: AbortSignal) => {
    if (signal?.aborted) throw new Error('已取消本次提问。')
    const config = read()
    legacy.retain(config.localKey ? undefined : config.encryptedKey)
    if (config.localKey) return { model: config.model, prompts: config.prompts, key: config.localKey }
    if (!config.encryptedKey) throw new Error('请先在复盘助手设置中保存 DeepSeek 密钥。')

    const key = await legacy.read(config.encryptedKey)
    if (signal?.aborted) throw new Error('已取消本次提问。')
    if (!validKey(key)) throw new Error('旧密钥内容无效，请在设置中重新保存。')
    const latest = read()
    if (latest.encryptedKey !== config.encryptedKey || (latest.localKey && latest.localKey !== key)) {
      throw new Error('模型密钥已变化，请重试。')
    }
    // 旧版的密文可用于回退。此后优先读取本机密钥，手动替换或移除时一并清理。
    if (!latest.localKey) save({ ...latest, localKey: key })
    return { model: latest.model, prompts: latest.prompts, key }
  }

  return {
    settings: () => publicSettings(read()),
    configure,
    savePrompts: (input: unknown) => save({ ...read(), prompts: readPrompts(input, true) }),
    resolveCredential,
  }
}
