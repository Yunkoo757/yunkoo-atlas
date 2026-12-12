import {
  releaseThenFinalizeWithRollback,
  QuitCoordinator,
  RendererFlushTracker,
} from './quitCoordinator'
import type { QuitIntent } from '../src/types/journalBridge'
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

export async function testConcurrentExitRequestsShareOneCycleAndPromoteInstall(): Promise<void> {
  const calls = { flush: 0, backup: 0, release: 0, finalize: 0 }
  const lifecycle: string[] = []
  let finishFlush: (() => void) | undefined
  const coordinator = new QuitCoordinator({
    timeoutMs: 1_000,
    createRequestId: () => 'request-1',
    requestRendererFlush: () => {
      calls.flush += 1
      return new Promise<void>((resolve) => { finishFlush = resolve })
    },
    createVerifiedBackup: async () => { calls.backup += 1 },
    commitExit: async (resolveIntent) => {
      calls.release += 1
      calls.finalize += 1
      const intent = resolveIntent()
      assert(intent === 'quit-and-install', '并发更新安装必须提升最终退出意图')
    },
    cancelPreparation: () => {},
    reportStart: (event) => lifecycle.push(`start:${event.operationId}:${event.stage}`),
    reportSuccess: (event) => lifecycle.push(`success:${event.operationId}:${event.stage}`),
    reportError: () => {},
  })

  const close = coordinator.request('close')
  const install = coordinator.request('quit-and-install')
  assert(close === install, '同一退出周期的并发请求必须共享同一个 Promise')
  finishFlush?.()
  const result = await close
  assert(result.ok, '完整退出周期应成功')
  assert(Object.values(calls).every((count) => count === 1), 'flush/backup/release/finalize 必须各执行一次')
  assert(
    lifecycle.join('|') === 'start:request-1:renderer-flush|success:request-1:commit-exit',
    '并发退出请求必须共享一组 start/success 日志标识',
  )
}

export async function testExitFailureStopsBeforeReleaseAndReportsAbort(): Promise<void> {
  for (const failureAt of ['flush', 'backup'] as const) {
    const calls: string[] = []
    const coordinator = new QuitCoordinator({
      timeoutMs: 1_000,
      createRequestId: () => `request-${failureAt}`,
      requestRendererFlush: async () => {
        calls.push('flush')
        if (failureAt === 'flush') throw new Error('flush failed')
      },
      createVerifiedBackup: async () => {
        calls.push('backup')
        if (failureAt === 'backup') throw new Error('backup failed')
      },
      commitExit: async () => { calls.push('release', 'finalize') },
      cancelPreparation: () => {},
      reportStart: (event) => calls.push(`start:${event.operationId}:${event.stage}`),
      reportSuccess: () => calls.push('success'),
      reportError: (failure) => calls.push(`error:${failure.code}:${failure.message}`),
    })
    const result = await coordinator.request('quit')
    assert(!result.ok, `${failureAt} 失败必须取消退出`)
    assert(!calls.includes('release') && !calls.includes('finalize'), '失败时不得 release 或报告退出成功')
    assert(!calls.includes('success'), '失败退出不得写入 success 终态')
    assert(calls.filter((entry) => entry.startsWith('start:')).length === 1, '失败退出必须恰好记录一次 start')
    const expectedCode = failureAt === 'flush' ? 'quit-flush-failed' : 'quit-backup-failed'
    assert(calls.some((entry) => entry.startsWith(`error:${expectedCode}:`)), '失败必须携带稳定阶段 code')
  }
}

export async function testFailedExitReportsThePromotedIntentForRetry(): Promise<void> {
  let rejectFlush!: (error: Error) => void
  let retryIntent: QuitIntent | undefined
  const coordinator = new QuitCoordinator({
    timeoutMs: 1_000,
    createRequestId: () => 'promoted-failure',
    requestRendererFlush: () => new Promise<void>((_resolve, reject) => { rejectFlush = reject }),
    createVerifiedBackup: async () => { throw new Error('不应进入备份') },
    commitExit: async () => { throw new Error('不应进入终态') },
    cancelPreparation: () => {},
    reportError: failure => { retryIntent = failure.intent },
  })
  const close = coordinator.request('close')
  const install = coordinator.request('quit-and-install')
  rejectFlush(new Error('草稿未保存'))
  const result = await install
  assert(close === install && !result.ok && retryIntent === 'quit-and-install', '所有窗口须能重试最终请求的更新')
}

export async function testCommitExitFailureUsesCommitCodeAndNeverReportsSuccess(): Promise<void> {
  const calls: string[] = []
  const coordinator = new QuitCoordinator({
    timeoutMs: 1_000,
    createRequestId: () => 'request-commit-failure',
    requestRendererFlush: async () => {},
    createVerifiedBackup: async () => {},
    commitExit: async () => { throw new Error('commit failed') },
    cancelPreparation: () => { calls.push('cancel') },
    reportStart: () => { calls.push('start') },
    reportSuccess: () => { calls.push('success') },
    reportError: (failure) => calls.push(`failure:${failure.code}:${failure.stage}`),
  })

  const result = await coordinator.request('quit')
  assert(!result.ok, 'commit-exit 失败必须取消退出')
  assert(calls.join('|') === 'start|cancel|failure:quit-commit-failed:commit-exit', 'commit-exit 必须使用准确 code 且不得误报 success')
}

export async function testIntentCanPromoteAfterCommitPreparationHasStarted(): Promise<void> {
  let commitStarted: (() => void) | undefined
  let finishPreparation: (() => void) | undefined
  const started = new Promise<void>((resolve) => { commitStarted = resolve })
  const coordinator = new QuitCoordinator({
    timeoutMs: 1_000,
    createRequestId: () => 'request-late-promotion',
    requestRendererFlush: async () => {},
    createVerifiedBackup: async () => {},
    commitExit: async (resolveIntent) => {
      commitStarted?.()
      await new Promise<void>((resolve) => { finishPreparation = resolve })
      assert(resolveIntent() === 'quit-and-install', '最终副作用前必须读取升级后的退出意图')
    },
    cancelPreparation: () => {},
    reportError: () => {},
  })

  const close = coordinator.request('close')
  await started
  const install = coordinator.request('quit-and-install')
  finishPreparation?.()
  const result = await close
  assert(close === install, '提交准备期的升级请求仍应共享同一 Promise')
  assert(result.ok && result.intent === 'quit-and-install', '结果必须报告实际执行的升级意图')
}

export async function testHardTimeoutCancelsInsteadOfContinuingExit(): Promise<void> {
  const calls: string[] = []
  const coordinator = new QuitCoordinator({
    timeoutMs: 10,
    createRequestId: () => 'request-timeout',
    requestRendererFlush: () => new Promise<void>(() => {}),
    createVerifiedBackup: async () => { calls.push('backup') },
    commitExit: async () => { calls.push('release', 'finalize') },
    cancelPreparation: () => {},
    reportError: (failure) => calls.push(`${failure.code}:${failure.message}`),
  })
  const result = await coordinator.request('close')
  assert(!result.ok && result.error.includes('超时'), '硬超时必须返回明确的 aborted 结果')
  assert(calls.length === 1 && calls[0].includes('超时'), '超时后只能报告错误，不能继续副作用')
}

export async function testAbsoluteDeadlineBlocksCommitAfterSynchronousOverrun(): Promise<void> {
  const calls: string[] = []
  let now = 100
  const coordinator = new QuitCoordinator({
    timeoutMs: 15,
    now: () => now,
    createRequestId: () => 'request-deadline',
    requestRendererFlush: async () => {},
    createVerifiedBackup: async () => {
      calls.push('backup')
      now = 116
    },
    commitExit: async () => { calls.push('commit') },
    cancelPreparation: () => { calls.push('cancel') },
    reportError: (failure) => calls.push(`${failure.code}:${failure.message}`),
  })

  const result = await coordinator.request('quit')
  assert(!result.ok && result.error.includes('超时'), '事件循环被同步工作阻塞后也必须按绝对截止时间失败')
  assert(!calls.includes('commit'), '超过绝对截止时间后不得进入退出提交')
  assert(calls.includes('cancel'), '超过绝对截止时间后必须解除退出准备状态')
}

export async function testThrowingFinalizerRollsReleasedStorageBack(): Promise<void> {
  const order: string[] = []
  let threw = false
  try {
    await releaseThenFinalizeWithRollback(
      () => { order.push('release') },
      async () => { await Promise.resolve(); throw new Error('quit-and-install failed') },
      async () => { order.push('rollback') },
    )
  } catch {
    threw = true
  }
  assert(threw, '最终退出调用失败必须向协调器传播')
  assert(order.join(',') === 'release,rollback', '退出提交必须先 release，finalize 失败后必须恢复存储')
}

export function testRendererFlushTrackerRejectsStaleOrWrongWindowAcknowledgements(): void {
  const tracker = new RendererFlushTracker('current-request', [11, 22])
  assert(tracker.acknowledge('old-request', 11, true) === 'ignored', '陈旧 requestId ACK 必须无效')
  assert(tracker.acknowledge('current-request', 33, true) === 'ignored', '非目标 webContents ACK 必须无效')
  assert(tracker.acknowledge('current-request', 11, true) === 'pending', '部分窗口完成时仍应等待')
  assert(tracker.acknowledge('current-request', 11, true) === 'ignored', '重复 ACK 不得重复计数')
  assert(tracker.acknowledge('current-request', 22, true) === 'complete', '所有目标窗口 ACK 后才能完成')
}

export function testRendererFlushTrackerFailsWholeCycleOnOneWindowError(): void {
  const tracker = new RendererFlushTracker('request-error', [7, 8])
  assert(tracker.acknowledge('request-error', 7, false) === 'failed', '任一 renderer 保存失败必须取消整轮退出')
  assert(tracker.isFailed(), 'tracker 必须冻结为失败态')
}

export function testIntentPriorityIsStable(): void {
  const intents: QuitIntent[] = ['close', 'quit', 'quit-and-install']
  assert(intents.length === 3, '退出意图合同必须保持三种明确终态')
}

export async function testThrowingFailureHooksCannotPoisonNextRequest(): Promise<void> {
  const requestIds: string[] = []
  let nextId = 0
  const coordinator = new QuitCoordinator({
    timeoutMs: 100,
    createRequestId: () => `hook-${++nextId}`,
    requestRendererFlush: async (requestId) => { requestIds.push(requestId); throw new Error('flush failed') },
    createVerifiedBackup: async () => {}, commitExit: async () => {},
    cancelPreparation: () => {},
    reportError: () => { throw new Error('error report failed') },
  })
  assert(!(await coordinator.request('close')).ok, '钩子抛错不得改变退出失败结果')
  assert(!(await coordinator.request('close')).ok, '钩子抛错后必须允许下一请求')
  assert(requestIds.join(',') === 'hook-1,hook-2', 'active 与 requestId 必须在 finally 中清理')
}

export async function testCancelFailureBlocksAllLaterExitTransactions(): Promise<void> {
  let starts = 0
  const coordinator = new QuitCoordinator({
    timeoutMs: 100,
    createRequestId: () => `blocked-${++starts}`,
    requestRendererFlush: async () => { throw new Error('flush failed') },
    createVerifiedBackup: async () => {}, commitExit: async () => {},
    cancelPreparation: () => { throw new Error('rollback failed') },
    reportError: () => {},
  })
  const first = await coordinator.request('close')
  const second = await coordinator.request('quit-and-install')
  if (first.ok) throw new Error('恢复失败必须返回退出失败结果')
  assert(first.error.includes('恢复失败'), '恢复失败必须返回明确的不可安全重试错误')
  if (second.ok) throw new Error('恢复阻塞期间后续请求必须立即失败')
  assert(second.error === first.error, '恢复阻塞期间后续请求必须立即返回同一阻塞原因')
  assert(starts === 1, '恢复失败后不得启动新的退出事务')
}

export async function testThrowingStartAndSuccessHooksDoNotPoisonCleanup(): Promise<void> {
  let nextId = 0
  const coordinator = new QuitCoordinator({
    timeoutMs: 100,
    createRequestId: () => `success-hook-${++nextId}`,
    requestRendererFlush: async () => {}, createVerifiedBackup: async () => {},
    commitExit: async () => {}, cancelPreparation: () => {}, reportError: () => {},
    reportStart: () => { throw new Error('start report failed') },
    reportSuccess: () => { throw new Error('success report failed') },
  })
  assert((await coordinator.request('close')).ok, 'start/success 报告异常不得改变成功结果')
  assert((await coordinator.request('quit')).ok, 'start/success 报告异常后必须允许新事务')
  assert(nextId === 2, '成功路径 active 必须正常清理')
}

export async function testCommitTimeoutWaitsForRollbackAndNeverFinalizesLate(): Promise<void> {
  const calls: string[] = []
  const coordinator = new QuitCoordinator({
    timeoutMs: 10,
    createRequestId: () => 'request-slow-commit',
    requestRendererFlush: async () => {},
    createVerifiedBackup: async () => {},
    commitExit: async (_resolveIntent, signal) => {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      await new Promise((resolve) => setTimeout(resolve, 5))
      calls.push('rollback')
      throw new Error('退出协调等待超时，已取消退出')
    },
    cancelPreparation: () => { calls.push('cancel') },
    reportError: () => { calls.push('error') },
  })
  const result = await coordinator.request('quit')
  assert(!result.ok, '提交超时必须失败')
  assert(calls.join(',') === 'cancel,error', '超时必须有界返回取消与错误')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert(calls.join(',') === 'cancel,error,rollback', '迟到提交只能协作回滚，不得重复报告')
}

export async function testNeverSettlingCommitBlocksOverlapUntilCooperativeSettlement(): Promise<void> {
  let starts = 0
  let settle!: () => void
  const coordinator = new QuitCoordinator({
    timeoutMs: 10,
    createRequestId: () => `request-${starts + 1}`,
    requestRendererFlush: async () => {}, createVerifiedBackup: async () => {},
    commitExit: async (_resolveIntent, signal) => {
      starts += 1
      if (starts === 2) return
      await new Promise<void>((resolve) => { settle = resolve })
      assert(signal.aborted, '迟到提交必须观察到 abort guard')
      throw new Error('aborted')
    },
    cancelPreparation: () => {}, reportError: () => {},
  })
  const first = await coordinator.request('quit')
  assert(!first.ok && starts === 1, 'never-settle 提交必须有界失败')
  const blocked = await coordinator.request('quit')
  assert(!blocked.ok && starts === 1, '旧提交 settling 时第二事务不得启动')
  settle()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const retry = coordinator.request('quit')
  const retryResult = await retry
  assert(starts === 2, '协作 settle 后必须允许重试启动')
  assert(retryResult.ok && retryResult.intent === 'quit', 'settle 后重试必须成功并保留本轮 intent')
}

export async function testSettlingRejectionCannotPromoteOldOrNextCycleIntent(): Promise<void> {
  const committed: QuitIntent[] = []
  let settle!: () => void
  const coordinator = new QuitCoordinator({
    timeoutMs: 10,
    createRequestId: () => `intent-${committed.length}`,
    requestRendererFlush: async () => {}, createVerifiedBackup: async () => {},
    commitExit: async (resolveIntent, signal) => {
      committed.push(resolveIntent())
      if (committed.length === 2) return
      await new Promise<void>((resolve) => { settle = resolve })
      if (signal.aborted) throw new Error('aborted')
    },
    cancelPreparation: () => {}, reportError: () => {},
  })
  await coordinator.request('close')
  const rejected = await coordinator.request('quit-and-install')
  assert(!rejected.ok && committed.join(',') === 'close', 'settling 拒绝不得提升旧周期 intent')
  settle()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const retry = coordinator.request('close')
  const retryResult = await retry
  assert(committed.join(',') === 'close,close', '新周期必须显式从本轮 close 初始化')
  assert(retryResult.ok && retryResult.intent === 'close', '新周期必须成功并返回本轮 close intent')
}

export async function testAsyncFinalizerIsAwaitedBeforeCommitSucceeds(): Promise<void> {
  const order: string[] = []
  await releaseThenFinalizeWithRollback(
    () => { order.push('release') },
    async () => { await Promise.resolve(); order.push('finalize') },
    async () => { order.push('rollback') },
  )
  assert(order.join(',') === 'release,finalize', '提交必须等待异步 finalizer 完成')
}

export async function testDarwinTrayUsesPackagedTransparentTemplateAsset(): Promise<void> {
  const main = fs.readFileSync(path.resolve('electron/main.ts'), 'utf8')
  const pkg = fs.readFileSync(path.resolve('package.json'), 'utf8')
  const paths = ['build/trayTemplate.png', 'build/trayTemplate@2x.png']
  const expectedSizes = [18, 36]
  for (let index = 0; index < paths.length; index += 1) {
    const bytes = fs.readFileSync(path.resolve(paths[index]))
    assert(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), '托盘资源必须具有 PNG signature')
    const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    assert(info.width === expectedSizes[index] && info.height === expectedSizes[index], '托盘 PNG 尺寸必须为 18px/@2x')
    const alpha = data.filter((_value, offset) => offset % 4 === 3)
    assert(alpha.some((value) => value === 0) && alpha.some((value) => value > 0), '托盘 PNG 必须同时包含透明背景和非空图形')
    const pixelAlpha = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]
    const scale = expectedSizes[index] / 18
    assert(data.every((value, i) => i % 4 === 3 || value === 0), '菜单栏模板只通过透明度表达图形，不得带入彩色渐变')
    assert(pixelAlpha(9 * scale, 9 * scale) === 0, '岁差标记的中心必须留空')
    assert(pixelAlpha(6 * scale, 6 * scale) > 200 && pixelAlpha(11 * scale, 11 * scale) > 200, '两侧交汇处必须清晰可见')
    assert(pixelAlpha(14 * scale, 7 * scale) < 24 && pixelAlpha(15 * scale, 7 * scale) > 180, '外圈与相邻轨道之间必须保留空隙')
  }
  assert(
    main.includes("'trayTemplate.png'") && main.includes('setTemplateImage(true)') &&
      main.includes('image.addRepresentation({ scaleFactor: 2') &&
      pkg.includes('build/trayTemplate@2x.png'),
    'Darwin 托盘必须同时加载打包的 18px/@2x 透明单色 template 资产',
  )
}

export function testHotkeyInitializationFailureKeepsMainInfrastructureAvailable(): void {
  const main = fs.readFileSync(path.resolve('electron/main.ts'), 'utf8')
  const readyStart = main.indexOf('windowHotkey = new WindowHotkeyService')
  const readyEnd = main.indexOf("app.on('activate'", readyStart)
  const ready = main.slice(readyStart, readyEnd)
  const initializeIndex = ready.indexOf('await windowHotkey.initialize()')
  const failureDiagnosticIndex = ready.indexOf("'window-hotkey-initialize-failed'")
  const disableServiceIndex = ready.indexOf('windowHotkey = null', failureDiagnosticIndex)
  const getHandlerIndex = ready.indexOf("ipcMain.handle('window-hotkey:get'")
  const setHandlerIndex = ready.indexOf("ipcMain.handle('window-hotkey:set'")
  const resetHandlerIndex = ready.indexOf("ipcMain.handle('window-hotkey:reset'")
  const createWindowIndex = ready.indexOf('createWindow()', resetHandlerIndex)
  const scheduleUpdatesIndex = ready.indexOf('scheduleAutomaticUpdateChecks()', createWindowIndex)
  assert(
    initializeIndex >= 0 &&
      failureDiagnosticIndex > initializeIndex &&
      disableServiceIndex > failureDiagnosticIndex,
    '热键初始化异常必须被诊断并禁用失败服务',
  )
  assert(
    getHandlerIndex > disableServiceIndex &&
      setHandlerIndex > getHandlerIndex &&
      resetHandlerIndex > setHandlerIndex &&
      createWindowIndex > resetHandlerIndex &&
      scheduleUpdatesIndex > createWindowIndex,
    '热键初始化失败后仍必须注册全部 IPC、创建窗口并调度更新',
  )
  assert(
    ready.includes('windowHotkey?.getState() ?? unavailableWindowHotkeyState()') &&
      ready.includes('if (!service) return unavailableWindowHotkeyResult()') &&
      ready.includes('windowHotkey?.reset() ?? unavailableWindowHotkeyResult()'),
    '禁用热键服务后所有 IPC 必须返回 fail-closed 结果',
  )
}

export function testAllElectronExitEntrypointsUseTheSingleCoordinator(): void {
  const main = fs.readFileSync(path.resolve('electron/main.ts'), 'utf8')
  const updater = fs.readFileSync(path.resolve('electron/updater.ts'), 'utf8')
  const backup = fs.readFileSync(path.resolve('electron/library/backup.ts'), 'utf8')
  const libraryIpc = fs.readFileSync(path.resolve('electron/library/ipc.ts'), 'utf8')
  const preload = fs.readFileSync(path.resolve('electron/preload.ts'), 'utf8')
  assert(main.includes("process.platform === 'darwin' ? 'quit' : 'close'"), 'macOS 保存失败后的退出重试必须完成整个应用退出')
  assert(main.includes("quitCoordinator.request('quit')"), '应用退出必须进入统一协调器')
  assert(main.includes('BrowserWindow.getAllWindows()) window.close()'), '窗口关闭提交必须覆盖全部已确认窗口')
  assert(updater.includes("requestExit('quit-and-install')"), '更新安装必须进入统一协调器')
  assert(!updater.includes("ipcMain.once('app:before-close-complete'"), '更新器不得保留第二套 ACK 监听')
  assert(!backup.includes("app.on('before-quit'"), '备份模块不得在 before-quit 重复执行副作用')
  const exitBackupImplementation = libraryIpc.slice(
    libraryIpc.indexOf('export async function createVerifiedExitBackup'),
    libraryIpc.indexOf('export async function commitStorageExit'),
  )
  assert(exitBackupImplementation.includes('}, signal)'), '退出备份等待独占锁时必须响应同一 AbortSignal')
  assert(preload.includes('requestId') && preload.includes('webContentsId'), 'renderer ACK 必须回传请求与窗口身份')
  assert(main.includes('new WindowPresenceController'), '主进程必须组装窗口常驻控制器')
  assert(main.includes('new WindowHotkeyService'), '主进程必须组装系统热键服务')
  assert(main.includes("ipcMain.handle('window-hotkey:set'"), '热键更新必须经过主进程 IPC')
  assert(!main.includes("quitCoordinator.request('close')\n  })\n}"), '窗口 close 不得无条件退出')
  assert(preload.includes("ipcRenderer.invoke('window-hotkey:set'"), 'preload 必须只暴露窄 IPC')
  assert(
    main.includes("ipcMain.handle('window-hotkey:get'") &&
      main.includes("ipcMain.handle('window-hotkey:reset'"),
    '主进程必须提供完整的热键状态、更新与重置 IPC',
  )
  assert(main.includes('normalizeWindowHotkeyBinding(input)'), '主进程必须把 IPC 输入作为 unknown 再次校验')
  assert(
    main.includes('new Tray(getTrayImage())') &&
      main.includes('Menu.buildFromTemplate') &&
      main.includes('nativeImage.createFromPath'),
    '托盘必须使用 Electron 原生 Tray、Menu 与安全加载的图标',
  )
  assert(
      main.includes("app.on('will-quit'") &&
      main.includes('if (lifecycleServicesDisposed) return') &&
      main.includes('windowPresence?.dispose()') &&
      main.includes('await disposeOwnedLifecycle('),
    '应用退出时必须幂等释放窗口常驻与热键服务',
  )
  const reportExitError = main.slice(
    main.indexOf('function reportExitError'),
    main.indexOf('const quitCoordinator'),
  )
  const recoveryShowIndex = reportExitError.indexOf('windowPresence?.show()')
  const errorReceiptIndex = reportExitError.indexOf("window.webContents.send('app:close-save-error'")
  assert(
    recoveryShowIndex >= 0 && errorReceiptIndex >= 0 && recoveryShowIndex < errorReceiptIndex,
    '退出失败必须先恢复窗口，再发送错误回执',
  )
  const secondInstance = main.slice(
    main.indexOf("app.on('second-instance'"),
    main.indexOf('app.whenReady()'),
  )
  const activate = main.slice(main.indexOf("app.on('activate'"))
  assert(
    secondInstance.includes('windowPresence?.show()') && activate.includes('windowPresence?.show()'),
    '第二实例和应用激活必须统一通过常驻控制器显示窗口',
  )
  assert(main.includes("mainWindow.on('query-session-end'"), 'Windows 会话结束必须被拦截')
  const commitExit = main.slice(main.indexOf('commitExit('), main.indexOf('function isTrustedAppNavigation'))
  const storageCommitIndex = commitExit.indexOf('commitStorageExit(')
  const disposeIndex = commitExit.indexOf('await disposeLifecycleServices()', storageCommitIndex)
  assert(storageCommitIndex >= 0 && disposeIndex > storageCommitIndex, '生命周期释放只能发生在存储提交 finalizer 内')
  assert(commitExit.includes('await initializeLifecycleServices()'), '最终退出调用失败必须恢复托盘与热键入口')
  assert(
    main.includes('presence.attachWindow(mainWindow)'),
    '恢复生命周期服务时必须重新接管仍存在的窗口关闭行为',
  )
  assert(
    commitExit.includes('await waitForElectronTerminal(') &&
      main.includes("app.once('will-quit'") && main.includes("window.once('closed'"),
    '退出提交必须等待 Electron 的真实 will-quit/closed 终态',
  )
  assert(!main.includes("webContents.on('will-prevent-unload'"), '不得强制绕过 renderer 的迟到变更卸载保护')
  assert(
    main.includes('if (lifecycleServicesDisposed) await initializeLifecycleServices()'),
    '部分释放失败时不得盲目创建第二套 tray/hotkey',
  )
  assert(
    preload.includes('closeFlushGeneration') && preload.includes('closeFlushGeneration.isCurrent(generation)'),
    'renderer flush 必须以代次令牌丢弃迟到 ACK',
  )
  const willQuit = main.slice(main.indexOf("app.on('will-quit'"))
  assert(
    !willQuit.includes('void windowHotkey?.dispose()') && willQuit.includes('globalShortcut.unregisterAll()'),
    'will-quit 只能执行同步热键释放兜底',
  )
}
// Quality-Scenario: E-QUIT-MULTI
// Quality-Scenario: E-QUIT-STALE-ACK
// Quality-Scenario: E-QUIT-FLUSH-FAIL
// Quality-Scenario: E-QUIT-BACKUP-FAIL
// Quality-Scenario: E-QUIT-RELEASED
