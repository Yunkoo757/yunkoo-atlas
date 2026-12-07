import { app, ipcMain, safeStorage, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import {
  REVIEW_ASSISTANT_CHANNELS as channel, type ReviewAssistantResponse, type ReviewAssistantStreamEvent,
} from '../../src/features/reviewAssistant/contracts'
import { AGENT_CHANNELS, DEFAULT_AI_BASE_URL, normalizeAiBaseUrl } from '../../src/features/reviewAssistant/agentContracts'
import { createDeepSeekProvider, readDiagnosisEvidence, sanitizeAgentMessages, sanitizeAgentTools } from './deepseek'
import { createAssistantSettingsStore } from './settingsStore'
import { readReviewQuestion, record, reviewRequestId } from './questionWire'
import { SYSTEM_RULE_CHANNELS } from '../../src/features/reviewAssistant/systemRules'
import { createSystemRuleStore } from './systemRuleStore'
import { FEEDBACK_MEMORY_CHANNELS } from '../../src/features/reviewAssistant/feedbackMemory'
import { withActiveLibraryIdentity } from '../library/ipc'
import { createFeedbackMemoryStore } from './feedbackMemoryStore'

const validModel = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:/\-]{0,119}$/.test(value)
const validKey = (value: unknown): value is string => typeof value === 'string' && /^[!-~]{8,256}$/.test(value)

export function registerReviewAssistantIpc(getMainWindow: () => BrowserWindow | null): void {
  const file = path.join(app.getPath('userData'), 'review-assistant.json')
  const provider = createDeepSeekProvider()
  const rules = createSystemRuleStore(path.join(app.getPath('userData'), 'review-assistant-system-rules.json'))
  const feedback = createFeedbackMemoryStore(path.join(app.getPath('userData'), 'review-assistant-feedback'))
  const store = createAssistantSettingsStore(file, async ciphertext => {
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error()
      return (await safeStorage.decryptStringAsync(Buffer.from(ciphertext, 'base64'))).result
    } catch {
      throw new Error('旧密钥尚未迁移。可以在系统弹窗允许读取，或在复盘助手设置中直接重新保存密钥。')
    }
  })
  let inFlight: object | null = null
  type Operation = { id: string; controller: AbortController; charts?: { name: string; baseUrl: string; pending: number } }
  let activeQuestion: Operation | null = null

  const allowed = (event: IpcMainInvokeEvent) => {
    const window = getMainWindow()
    return Boolean(window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame)
  }
  const handle = <T>(name: string, op: (input: unknown, expected?: unknown) => T | Promise<T>) => {
    ipcMain.handle(name, async (event, input, expected): Promise<ReviewAssistantResponse<T>> => {
      if (!allowed(event)) return { ok: false, error: '当前窗口不能访问复盘助手。' }
      try { return { ok: true, value: await op(input, expected) } }
      catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : '复盘助手暂时不可用。' }
      }
    })
  }
  const useCredential = async <T>(
    run: (resolved: Awaited<ReturnType<typeof store.resolveCredential>>) => Promise<T>,
    owner: object = {},
    signal?: AbortSignal,
  ) => {
    if (inFlight) throw new Error('DeepSeek 正在处理上一条请求。')
    inFlight = owner
    try {
      const resolved = await store.resolveCredential(signal)
      if (signal?.aborted) throw new Error('已取消本次提问。')
      return await run(resolved)
    } finally {
      if (inFlight === owner) inFlight = null
    }
  }

  handle(channel.settings, store.settings)
  handle(channel.configure, store.configure)
  handle(channel.prompts, store.savePrompts)
  handle(AGENT_CHANNELS.playbook, store.savePlaybook)
  handle(SYSTEM_RULE_CHANNELS.list, rules.list)
  handle(SYSTEM_RULE_CHANNELS.read, rules.read)
  handle(SYSTEM_RULE_CHANNELS.save, rules.save)
  handle(FEEDBACK_MEMORY_CHANNELS.list, () => withActiveLibraryIdentity(feedback.list))
  handle(FEEDBACK_MEMORY_CHANNELS.change, (input, token) =>
    withActiveLibraryIdentity((target, lifecycleId) => feedback.change(target, lifecycleId, token, input)))
  handle(channel.test, input => {
    const draft = record(input)
    const draftModel = typeof draft.model === 'string' && draft.model.trim() ? draft.model.trim() : undefined
    const draftKey = typeof draft.apiKey === 'string' && draft.apiKey.trim() ? draft.apiKey.trim() : undefined
    const draftBaseUrl = draft.baseUrl !== undefined ? normalizeAiBaseUrl(draft.baseUrl) : undefined
    if (draftModel !== undefined && !validModel(draftModel)) throw new Error('请输入有效的模型名称。')
    if (draftKey !== undefined && !validKey(draftKey)) throw new Error('请输入有效的 API 密钥。')
    if (draftKey !== undefined) {
      const current = store.settings()
      const model = draftModel ?? current.model
      const targetBaseUrl = draft.baseUrl !== undefined ? (draftBaseUrl ?? DEFAULT_AI_BASE_URL) : (current.baseUrl ?? DEFAULT_AI_BASE_URL)
      return (async () => {
        if (inFlight) throw new Error('模型正在处理上一条请求。')
        const owner = {}
        inFlight = owner
        try {
          await provider.test(model, draftKey, targetBaseUrl)
          return { model }
        } finally {
          if (inFlight === owner) inFlight = null
        }
      })()
    }
    return useCredential(async ({ model, key, baseUrl }) => {
      const targetModel = draftModel ?? model
      const targetBaseUrl = draft.baseUrl !== undefined ? (draftBaseUrl ?? DEFAULT_AI_BASE_URL) : baseUrl
      await provider.test(targetModel, key, targetBaseUrl)
      return { model: targetModel }
    })
  })
  handle(channel.draft, input => {
    const evidence = readDiagnosisEvidence(input)
    return useCredential(({ model, prompts, key, baseUrl }) => provider.generate(model, key, evidence, prompts?.[evidence.type], baseUrl))
  })
  handle(channel.ask, async input => {
    const question = readReviewQuestion(input, readDiagnosisEvidence)
    if (inFlight) throw new Error('模型正在处理上一条请求。')
    const operation = { id: question.id, controller: new AbortController() }
    activeQuestion = operation
    const emit = (event: Omit<ReviewAssistantStreamEvent, 'id'>) => {
      if (operation.controller.signal.aborted) return
      const window = getMainWindow()
      if (window && !window.isDestroyed()) {
        window.webContents.send(channel.stream, { id: question.id, ...event } satisfies ReviewAssistantStreamEvent)
      }
    }
    try {
      return await useCredential(({ model, prompts, key, baseUrl }) => provider.ask(
        model, key, question, operation.controller.signal, prompts?.[question.prompt], emit, baseUrl,
      ), operation, operation.controller.signal)
    } finally {
      if (activeQuestion === operation) activeQuestion = null
    }
  })
  handle(AGENT_CHANNELS.agentStep, async input => {
    const raw = record(input)
    if (!reviewRequestId(raw.id)) throw new Error('请求编号无效。')
    const messages = sanitizeAgentMessages(raw.messages)
    const tools = sanitizeAgentTools(raw.tools)
    const maxTokens = typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens) ? raw.maxTokens : undefined
    const thinkingMode = raw.thinkingMode === 'deep' ? 'deep' as const : raw.thinkingMode === 'fast' ? 'fast' as const : undefined
    const expectedEndpoint = raw.expectedEndpoint === undefined ? null : record(raw.expectedEndpoint)
    const parallel = raw.independentChartRead === true
    const chartEndpoint = parallel && typeof expectedEndpoint?.name === 'string' && typeof expectedEndpoint.baseUrl === 'string'
      ? {name:expectedEndpoint.name, baseUrl:expectedEndpoint.baseUrl} : undefined
    if (parallel && (!chartEndpoint || tools?.length || messages.length !== 2 || messages[0].role !== 'system' || messages[1].role !== 'user' ||
        !Array.isArray(messages[1].content) || messages[1].content.filter(part => part.type === 'image_url').length !== 1)) {
      throw new Error('独立读图需要单张原图和已确认的模型。')
    }
    const current = activeQuestion
    const shared = parallel && current && inFlight === current && current.id === raw.id && current.charts &&
      current.charts.name === expectedEndpoint?.name && current.charts.baseUrl === expectedEndpoint?.baseUrl &&
      current.charts.pending < 2
    if (inFlight && !shared) throw new Error('模型正在处理上一条请求。')
    const operation: Operation = shared ? current : { id: raw.id, controller: new AbortController(),
      charts: chartEndpoint && {...chartEndpoint, pending: 0} }
    if (operation.charts) operation.charts.pending++
    activeQuestion = operation
    inFlight = operation
    const emit = (event: Omit<ReviewAssistantStreamEvent, 'id'>) => {
      if (operation.controller.signal.aborted) return
      const window = getMainWindow()
      if (window && !window.isDestroyed()) {
        window.webContents.send(channel.stream, { id: raw.id as string, ...event } satisfies ReviewAssistantStreamEvent)
      }
    }
    try {
      const { model, key, baseUrl } = await store.resolveCredential(operation.controller.signal)
      if (operation.controller.signal.aborted) throw new Error('已取消本次提问。')
      if (expectedEndpoint && (expectedEndpoint.name !== model || expectedEndpoint.baseUrl !== baseUrl)) {
        throw new Error('模型设置已变化，请重新确认本次核对。')
      }
      return await provider.agentStep(model, key, { id: raw.id, messages, tools, maxTokens, thinkingMode },
        operation.controller.signal, expectedEndpoint ? undefined : emit, baseUrl)
    } finally {
      if (operation.charts) operation.charts.pending--
      if (!operation.charts?.pending) {
        if (activeQuestion === operation) activeQuestion = null
        if (inFlight === operation) inFlight = null
      }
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
