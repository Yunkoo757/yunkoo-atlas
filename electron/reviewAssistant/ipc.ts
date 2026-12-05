import { app, ipcMain, safeStorage, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import {
  REVIEW_ASSISTANT_CHANNELS as channel, type ReviewAssistantResponse,
} from '../../src/features/reviewAssistant/contracts'
import { createDeepSeekProvider, readDiagnosisEvidence } from './deepseek'
import { createAssistantSettingsStore } from './settingsStore'
import { readReviewQuestion, reviewRequestId } from './questionWire'

export function registerReviewAssistantIpc(getMainWindow: () => BrowserWindow | null): void {
  const file = path.join(app.getPath('userData'), 'review-assistant.json')
  const provider = createDeepSeekProvider()
  const store = createAssistantSettingsStore(file, async ciphertext => {
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error()
      return (await safeStorage.decryptStringAsync(Buffer.from(ciphertext, 'base64'))).result
    } catch {
      throw new Error('旧密钥尚未迁移。可以在系统弹窗允许读取，或在复盘助手设置中直接重新保存密钥。')
    }
  })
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
  handle(channel.test, () => useCredential(async ({ model, key }) => {
    await provider.test(model, key)
    return { model }
  }))
  handle(channel.draft, input => {
    const evidence = readDiagnosisEvidence(input)
    return useCredential(({ model, prompts, key }) => provider.generate(model, key, evidence, prompts?.[evidence.type]))
  })
  handle(channel.ask, async input => {
    const question = readReviewQuestion(input, readDiagnosisEvidence)
    if (inFlight) throw new Error('DeepSeek 正在处理上一条请求。')
    const operation = { id: question.id, controller: new AbortController() }
    activeQuestion = operation
    try {
      return await useCredential(({ model, prompts, key }) => provider.ask(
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
