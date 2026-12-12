import { LibraryStorage } from './storage'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import initSqlJs from 'sql.js'
import {
  writeLibraryBackup,
  deleteBackupAtPath,
  getBackupStatsAtPath,
  rotateBackups,
  protectPendingRestore,
  restoreBackupAtPath,
  verifyBackupAtPath,
} from './backup'
import { getLibraryPaths } from './paths'
import { recoverInterruptedLibraryReplacement } from './libraryReplacement'
import { validateLibraryDatabaseFile } from './libraryInspection'
import { SCHEMA_VERSION } from '../../src/storage/types'
import { createEmptyPersistedSnapshot } from '../../src/storage/emptySnapshot'
import { createHash } from 'node:crypto'

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

function backupFixture(root: string, describe: () => { tradeCount: number; strategyCount: number; files: string[] }) {
  return {
    getLibraryPath: () => root,
    captureLibraryExport() {
      const { tradeCount, strategyCount, files } = describe()
      return {
        manifestBytes: fs.existsSync(path.join(root, 'manifest.json'))
          ? fs.readFileSync(path.join(root, 'manifest.json'))
          : Buffer.from(JSON.stringify({ libraryId: 'isolated-backup-test', schemaVersion: SCHEMA_VERSION })),
        databaseBytes: fs.readFileSync(path.join(root, 'journal.db')),
        attachments: files.map(fileName => ({ fileName, byteSize: fs.statSync(path.join(root, 'attachments', fileName)).size })),
        tradeCount,
        strategyCount,
      }
    },
  }
}

async function createVerifiableBackup(
  root: string,
  options: {
    referencedAssetId?: string
    includeAsset?: boolean
    omitSnapshot?: boolean
    emptyLibraryBackup?: boolean
  } = {},
): Promise<string> {
  const includeAsset = options.includeAsset ?? true
  const attachments = path.join(root, 'attachments')
  fs.mkdirSync(attachments, { recursive: true })
  if (includeAsset) {
    fs.writeFileSync(path.join(attachments, 'asset-1.bin'), Buffer.from('original-asset'))
  }

  const SQL = await initSqlJs({
    locateFile: () => path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'),
  })
  const db = new SQL.Database()
  try {
    db.run(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE assets (
        id TEXT PRIMARY KEY,
        mime TEXT NOT NULL,
        file_name TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
    `)
    const baseSnapshot = createEmptyPersistedSnapshot()
    const trades = options.referencedAssetId
      ? [{
          id: 'trade-1',
          ref: 'TRD-1',
          symbol: 'BTCUSDT',
          tradeKind: 'live' as const,
          liveStageId: baseSnapshot.currentLiveStageId,
          strategyId: 'strategy-1',
          openedAt: '2026-07-14',
          closedAt: null,
          side: 'long',
          status: 'open' as const,
          conviction: 'medium' as const,
          entry: 1,
          exit: null,
          size: 1,
          pnl: null,
          rMultiple: null,
          tags: [],
          mistakeTags: [],
          reviewStatus: 'unreviewed' as const,
          reviewCategory: 'normal' as const,
          note: `<p><img src="journal-asset://${options.referencedAssetId}"></p>`,
        }]
      : []
    if (!options.omitSnapshot) {
      db.run('INSERT INTO meta (key, value) VALUES (?, ?)', [
        'snapshot',
        JSON.stringify({
          ...baseSnapshot,
          trades,
        }),
      ])
      db.run('INSERT INTO meta (key, value) VALUES (?, ?)', [
        'schemaVersion',
        String(SCHEMA_VERSION),
      ])
    }
    if (includeAsset) {
      db.run('INSERT INTO assets VALUES (?, ?, ?, ?, ?)', [
        'asset-1',
        'application/octet-stream',
        'asset-1.bin',
        14,
        '2026-07-14T08:00:00.000Z',
      ])
    }
    fs.writeFileSync(path.join(root, 'journal.db'), Buffer.from(db.export()))
    fs.writeFileSync(
      path.join(root, 'manifest.json'),
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, libraryId: 'backup-test-library' }),
      'utf8',
    )

    const backup = writeLibraryBackup(
      backupFixture(root, () => ({
        tradeCount: trades.length,
        strategyCount: 0,
        files: includeAsset ? ['asset-1.bin'] : [],
      })),
      Date.UTC(2026, 6, 14, 8, 0, 0),
      { emptyLibrary: options.emptyLibraryBackup },
    )
    if (!backup) throw new Error('测试恢复点创建失败')
    return backup
  } finally {
    db.close()
  }
}

export async function testExitBackupCanExplicitlyVerifyARecoverableEmptyLibrary(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-verify-empty-'))
  try {
    const backup = await createVerifiableBackup(root, {
      includeAsset: false,
      omitSnapshot: true,
      emptyLibraryBackup: true,
    })
    const result = await verifyBackupAtPath(root, path.basename(backup))
    assert(result.status === 'verified' && result.emptyLibrary === true, '普通产品入口必须能重验带标记的空库恢复点')
    assert(result.tradeCount === 0 && result.attachmentCount === 0, '空库恢复点必须证明计数均为零')
    assert(restoreBackupAtPath(root, path.basename(backup)), '普通恢复入口必须接受已验证的空库恢复点')
    const restored = await validateLibraryDatabaseFile(path.join(root, 'journal.db'), {
      allowEmptySnapshot: true,
    })
    assert(restored.tradeCount === 0 && restored.assets.length === 0, '空库恢复后必须仍是可打开的零数据资料库')
    assertVerificationWorkspaceRemoved(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testLegacyAttachmentFileBackupRemainsRestorable(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-legacy-attachments-'))
  try {
    const backup = await createVerifiableBackup(root)
    const metaPath = `${backup}.meta.json`
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
      attachmentEntries: Array<{ fileName: string; vaultName: string }>
      attachmentFiles?: string[]
    }
    const vault = path.join(root, 'backups', 'assets')
    const hashedVaultFile = path.join(vault, meta.attachmentEntries[0].vaultName)
    fs.copyFileSync(hashedVaultFile, path.join(vault, 'asset-1.bin'))
    meta.attachmentFiles = ['asset-1.bin']
    delete (meta as Partial<typeof meta>).attachmentEntries
    fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8')

    const verification = await verifyBackupAtPath(root, path.basename(backup))
    assert(verification.status === 'verified', '旧版附件文件名恢复点必须仍可验证')
    fs.writeFileSync(path.join(root, 'attachments', 'asset-1.bin'), 'changed', 'utf8')
    assert(restoreBackupAtPath(root, path.basename(backup)), '旧版附件文件名恢复点必须仍可恢复')
    assert(
      fs.readFileSync(path.join(root, 'attachments', 'asset-1.bin'), 'utf8') === 'original-asset',
      '旧版恢复点必须恢复原始附件字节',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testUnmarkedMissingSnapshotBackupRemainsInvalid(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-verify-unmarked-empty-'))
  try {
    const backup = await createVerifiableBackup(root, { includeAsset: false, omitSnapshot: true })
    const result = await verifyBackupAtPath(root, path.basename(backup))
    assert(result.status === 'invalid', '缺少显式空库标记时不得放宽 snapshot 验证')
    assert(result.error === '数据库或快照结构无法读取', '备份校验与恢复须使用数据库错误提示')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function assertVerificationWorkspaceRemoved(root: string): void {
  assert(
    !fs.readdirSync(root).some((name) => name.startsWith('.backup-verify-')),
    '恢复点验证结束后必须清理临时资料库',
  )
}

export async function testBackupVerificationRestoresDatabaseAndAttachmentBytes(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-verify-ok-'))
  try {
    const backup = await createVerifiableBackup(root)
    const result = await verifyBackupAtPath(root, path.basename(backup))
    assert(result.status === 'verified', '完整恢复演练应验证通过')
    assert(result.tradeCount === 0, '验证结果应包含实际交易数量')
    assert(result.attachmentCount === 1, '验证结果应包含实际附件数量')
    assertVerificationWorkspaceRemoved(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testBackupVerificationRejectsTamperedAttachmentBytes(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-verify-asset-'))
  try {
    const backup = await createVerifiableBackup(root)
    const meta = JSON.parse(fs.readFileSync(backup + '.meta.json', 'utf8')) as {
      attachmentEntries: { vaultName: string }[]
    }
    const vaultName = meta.attachmentEntries[0]?.vaultName
    if (!vaultName) throw new Error('测试恢复点缺少附件映射')
    fs.writeFileSync(path.join(root, 'backups', 'assets', vaultName), 'tampered-asset')

    const result = await verifyBackupAtPath(root, path.basename(backup))
    assert(result.status === 'invalid', '附件字节被篡改后必须拒绝恢复点')
    assertVerificationWorkspaceRemoved(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testVerificationChecksTheBytesActuallyCopiedIntoTheCandidate(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-staged-attachment-'))
  const copy = fs.copyFileSync
  try {
    const backup = await createVerifiableBackup(root)
    let copied = false
    fs.copyFileSync = (source, destination, flags) => {
      copy(source, destination, flags)
      if (String(destination).includes('.backup-verify-') && path.basename(String(destination)) === 'asset-1.bin') {
        copied = true
        fs.writeFileSync(destination, 'different-data')
      }
    }
    const result = await verifyBackupAtPath(root, backup)
    assert(copied && result.status === 'invalid', '同长度的暂存原图字节变化必须拒绝')
    assertVerificationWorkspaceRemoved(root)
  } finally { fs.copyFileSync = copy; fs.rmSync(root, { recursive: true, force: true }) }
}

export async function testVerificationPreservesDamagedSidecarsAndStillSupportsMissingLegacyMetadata() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-metadata-evidence-'))
  try {
    const file = await createVerifiableBackup(root, { includeAsset: false })
    const sidecar = file + '.meta.json'
    for (const raw of ['{incomplete', 'null', '[]']) {
      fs.writeFileSync(sidecar, raw)
      const result = await verifyBackupAtPath(root, file)
      assert(result.status === 'invalid', '损坏或非对象的恢复点说明必须被拒绝')
      assert(fs.readFileSync(sidecar, 'utf8') === raw, '验证失败不得用新的统计覆盖损坏原文')
    }
    fs.rmSync(sidecar)
    assert((await verifyBackupAtPath(root, file)).status === 'verified', '真正缺少说明且无附件的历史恢复点仍可验证')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

export async function testPruningKeepsOriginalImagesWhenSurvivingBackupMetadataIsIncomplete() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-incomplete-asset-map-'))
  try {
    const file = await createVerifiableBackup(root)
    const metadata = JSON.parse(fs.readFileSync(file + '.meta.json', 'utf8'))
    const original = path.join(root, 'backups', 'assets', metadata.attachmentEntries[0].vaultName)
    const other = path.join(root, 'backups', 'journal-2023-01-01-00-00-00-000Z.db')
    fs.writeFileSync(other, 'old')
    metadata.attachmentEntries = []
    fs.writeFileSync(file + '.meta.json', JSON.stringify(metadata))
    assert(deleteBackupAtPath(root, other), '删除另一个恢复点应成功')
    assert(fs.existsSync(original), '附件数与映射不符时不能回收仍被数据库引用的原图')
    metadata.attachmentCount = 0
    fs.writeFileSync(file + '.meta.json', JSON.stringify(metadata))
    assert((await verifyBackupAtPath(root, file)).status === 'invalid', '快照中实际仍有一张原图')
    fs.writeFileSync(other, 'another restore point')
    assert(deleteBackupAtPath(root, other) && fs.existsSync(original), '已验证损坏的零附件清单不能授权回收')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

export async function testVerificationCannotWriteItsReceiptIntoAReplacedMetadataFile() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-metadata-replaced-'))
  const open = LibraryStorage.prototype.open
  try {
    const file = await createVerifiableBackup(root)
    const sidecar = file + '.meta.json'
    const replacement = JSON.stringify({ ...JSON.parse(fs.readFileSync(sidecar, 'utf8')), tradeCount: 77 })
    LibraryStorage.prototype.open = async function (expectedId) {
      await open.call(this, expectedId)
      if (this.getLibraryPath().includes('.backup-verify-')) fs.writeFileSync(sidecar, replacement)
    }
    const result = await verifyBackupAtPath(root, file)
    assert(result.status === 'invalid', '验证期间恢复点说明变化时必须重新验证')
    assert(fs.readFileSync(sidecar, 'utf8') === replacement, '旧回执不能写进后来的恢复点说明')
  } finally { LibraryStorage.prototype.open = open; fs.rmSync(root, { recursive: true, force: true }) }
}

export async function testBackupVerificationRejectsTamperedMetadata(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-verify-meta-'))
  try {
    const backup = await createVerifiableBackup(root)
    const meta = JSON.parse(fs.readFileSync(backup + '.meta.json', 'utf8')) as Record<string, unknown>
    meta.tradeCount = 99
    fs.writeFileSync(backup + '.meta.json', JSON.stringify(meta), 'utf8')

    const result = await verifyBackupAtPath(root, path.basename(backup))
    assert(result.status === 'invalid', '恢复点元数据与数据库不一致时必须拒绝')
    assertVerificationWorkspaceRemoved(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testBackupVerificationRejectsTamperedManifest(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-verify-manifest-'))
  try {
    const backup = await createVerifiableBackup(root)
    fs.writeFileSync(backup + '.manifest.json', '{broken', 'utf8')

    const result = await verifyBackupAtPath(root, path.basename(backup))
    assert(result.status === 'invalid', '资料库清单损坏后不得标记为已验证')
    assertVerificationWorkspaceRemoved(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testRestoreCannotOverwriteAnotherPendingRecoveryMarker() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-pending-backup-restore-'))
  try {
    const backup = await createVerifiableBackup(root)
    for (const name of ['.backup-restore.json', '.journal-import.json']) {
      const marker = path.join(root, name)
      const pending = '{"version":1,"recoveryDir":".backup-restore-recovery-pending"}'
      fs.writeFileSync(marker, pending)
      const before = fs.readFileSync(path.join(root, 'journal.db'))
      let refused = false
      try { restoreBackupAtPath(root, backup) } catch { refused = true }
      assert(refused && fs.readFileSync(marker, 'utf8') === pending, '新恢复必须保留未处理事务的原始标记')
      assert(fs.readFileSync(path.join(root, 'journal.db')).equals(before), '拒绝前不得替换活动数据库')
      fs.rmSync(marker)
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
}

export async function testBackupVerificationRejectsTamperedDatabaseBytes(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-verify-database-'))
  try {
    const backup = await createVerifiableBackup(root)
    const bytes = fs.readFileSync(backup)
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff
    fs.writeFileSync(backup, bytes)

    const result = await verifyBackupAtPath(root, path.basename(backup))
    assert(result.status === 'invalid', '数据库字节被篡改后不得标记为已验证')
    assertVerificationWorkspaceRemoved(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testBackupVerificationRejectsMissingNoteAttachmentReferences(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-verify-reference-'))
  try {
    const backup = await createVerifiableBackup(root, {
      referencedAssetId: 'missing-asset',
      includeAsset: false,
    })

    const result = await verifyBackupAtPath(root, path.basename(backup))
    assert(result.status === 'invalid', '笔记引用缺少附件记录时不得标记为已验证')
    assertVerificationWorkspaceRemoved(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testDefaultBackupRotationKeepsSevenLatestRestorePoints(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-default-limit-'))
  try {
    fs.writeFileSync(path.join(root, 'journal.db'), 'snapshot')
    const counts = backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: [] }))
    for (let hour = 0; hour < 8; hour += 1) {
      writeLibraryBackup(counts, Date.UTC(2026, 6, 13, hour, 0, 0))
    }

    const backups = path.join(root, 'backups')
    rotateBackups(backups)
    const dbFiles = fs.readdirSync(backups).filter((name) => name.endsWith('.db'))
    assert(dbFiles.length === 7, '默认轮换上限应只保留最新 7 个恢复点')
    assert(
      !dbFiles.includes('journal-2026-07-13-00-00-00-000Z.db'),
      '默认轮换应删除最旧恢复点',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testBackupsCreatedInTheSameMillisecondRemainIndependent(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-collision-'))
  try {
    fs.writeFileSync(path.join(root, 'journal.db'), 'first-snapshot')
    const counts = backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: [] }))
    const now = Date.UTC(2026, 6, 13, 8, 0, 0)
    const first = writeLibraryBackup(counts, now)
    fs.writeFileSync(path.join(root, 'journal.db'), 'second-snapshot')
    const second = writeLibraryBackup(counts, now)

    assert(Boolean(first && second), '同一毫秒内的两次备份都应成功')
    assert(first !== second, '同一毫秒内的备份不得覆盖同名恢复点')
    assert(fs.readFileSync(first!, 'utf8') === 'first-snapshot', '首个恢复点内容不得被覆盖')
    assert(fs.readFileSync(second!, 'utf8') === 'second-snapshot', '第二个恢复点应保存最新内容')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testBackupRotationKeepsLatestRestorePointAndItsAttachments(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-rotate-'))
  try {
    const attachments = path.join(root, 'attachments')
    fs.mkdirSync(attachments, { recursive: true })
    fs.writeFileSync(path.join(root, 'journal.db'), 'v1')
    fs.writeFileSync(path.join(attachments, 'old.png'), 'old-image')
    const counts = backupFixture(root, () => ({
      tradeCount: 1,
      strategyCount: 1,
      files: fs.existsSync(path.join(attachments, 'new.png')) ? ['new.png'] : ['old.png'],
    }))
    writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 9, 0, 0))

    fs.rmSync(path.join(attachments, 'old.png'))
    fs.writeFileSync(path.join(attachments, 'new.png'), 'new-image')
    fs.writeFileSync(path.join(root, 'journal.db'), 'v2')
    writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 10, 0, 0))

    const backups = path.join(root, 'backups')
    rotateBackups(backups, { maxCount: 1, maxTotalSize: 1024 * 1024 })
    const dbFiles = fs.readdirSync(backups).filter((name) => name.endsWith('.db'))
    assert(dbFiles.length === 1 && dbFiles[0]!.includes('10-00-00'), '轮换应保留最新恢复点')
    const vaultFiles = fs.readdirSync(path.join(backups, 'assets'))
    assert(vaultFiles.length === 1, '轮换后应只保留最新恢复点引用的附件内容')
    assert(
      fs.readFileSync(path.join(backups, 'assets', vaultFiles[0]!)).toString() === 'new-image',
      '应保留最新恢复点引用的附件',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testBackupRotationPrefersAUserVerifiedRestorePoint(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-verified-retention-'))
  try {
    fs.writeFileSync(path.join(root, 'journal.db'), 'snapshot')
    const counts = backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: [] }))
    const verified = writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 8, 0, 0))!
    const middle = writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 9, 0, 0))!
    const newest = writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 10, 0, 0))!
    const meta = JSON.parse(fs.readFileSync(verified + '.meta.json', 'utf8'))
    meta.verification = { status: 'verified', checkedAt: Date.UTC(2026, 6, 13, 8, 5, 0) }
    fs.writeFileSync(verified + '.meta.json', JSON.stringify(meta), 'utf8')

    rotateBackups(path.join(root, 'backups'), { maxCount: 2 })

    assert(fs.existsSync(newest), '轮换必须保留最新恢复点')
    assert(fs.existsSync(verified), '剩余名额必须优先保留已经验证的恢复点')
    assert(!fs.existsSync(middle), '未验证的中间恢复点不得挤掉已验证恢复点')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testBackupRotationKeepsANonEmptyRestorePointAheadOfVerifiedEmptyPoints(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-non-empty-retention-'))
  try {
    fs.writeFileSync(path.join(root, 'journal.db'), 'snapshot')
    let tradeCount = 1
    const counts = backupFixture(root, () => ({ tradeCount, strategyCount: 0, files: [] }))
    const nonEmpty = writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 8, 0, 0))!
    tradeCount = 0
    const verifiedEmpty = writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 9, 0, 0))!
    const newestEmpty = writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 10, 0, 0))!
    for (const backup of [verifiedEmpty, newestEmpty]) {
      const meta = JSON.parse(fs.readFileSync(backup + '.meta.json', 'utf8'))
      meta.verification = { status: 'verified', checkedAt: Date.UTC(2026, 6, 13, 10, 5, 0) }
      fs.writeFileSync(backup + '.meta.json', JSON.stringify(meta), 'utf8')
    }

    rotateBackups(path.join(root, 'backups'), { maxCount: 2 })

    assert(fs.existsSync(newestEmpty), '轮换仍应保留最新恢复点')
    assert(fs.existsSync(nonEmpty), '空库恢复点不得挤掉最后一个非空恢复点')
    assert(!fs.existsSync(verifiedEmpty), '名额不足时应先淘汰较旧空库恢复点')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testCorruptBackupMetadataPreventsAssetVaultPruning(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-corrupt-meta-prune-'))
  try {
    const attachments = path.join(root, 'attachments')
    fs.mkdirSync(attachments, { recursive: true })
    fs.writeFileSync(path.join(root, 'journal.db'), 'v1')
    fs.writeFileSync(path.join(attachments, 'old.png'), 'old-image')
    const first = writeLibraryBackup(
      backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: ['old.png'] })),
      Date.UTC(2026, 6, 13, 9, 0, 0),
    )!

    fs.rmSync(path.join(attachments, 'old.png'))
    fs.writeFileSync(path.join(attachments, 'current.png'), 'current-image')
    fs.writeFileSync(path.join(root, 'journal.db'), 'v2')
    const current = writeLibraryBackup(
      backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: ['current.png'] })),
      Date.UTC(2026, 6, 13, 10, 0, 0),
    )!

    fs.writeFileSync(current + '.meta.json', '{broken', 'utf8')
    assert(deleteBackupAtPath(root, path.basename(first)), '删除旧恢复点应成功')

    const vaultFiles = fs.readdirSync(path.join(root, 'backups', 'assets'))
    assert(vaultFiles.length === 2, '任一现存元数据损坏时必须放弃整轮附件剪枝')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testBackupRotationNeverDeletesTheOnlyLatestRestorePoint(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-capacity-floor-'))
  try {
    const attachments = path.join(root, 'attachments')
    fs.mkdirSync(attachments, { recursive: true })
    fs.writeFileSync(path.join(root, 'journal.db'), 'latest-snapshot')
    fs.writeFileSync(path.join(attachments, 'large.png'), Buffer.alloc(128, 1))
    writeLibraryBackup(
      backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: ['large.png'] })),
      Date.UTC(2026, 6, 13, 10, 0, 0),
    )

    const backups = path.join(root, 'backups')
    rotateBackups(backups, { maxCount: 7, maxTotalSize: 1 })
    assert(
      fs.readdirSync(backups).filter((name) => name.endsWith('.db')).length === 1,
      '即使单份图片超过容量建议值，也必须保留最新恢复点',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testRestoreWithMissingAttachmentLeavesCurrentLibraryUntouched(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-safe-restore-'))
  try {
    const attachments = path.join(root, 'attachments')
    fs.mkdirSync(attachments, { recursive: true })
    fs.writeFileSync(path.join(root, 'journal.db'), 'backup-db')
    fs.writeFileSync(path.join(attachments, 'chart.png'), 'backup-image')
    const backup = writeLibraryBackup(
      backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: ['chart.png'] })),
      Date.UTC(2026, 6, 13, 10, 0, 0),
    )!

    fs.writeFileSync(path.join(root, 'journal.db'), 'current-db')
    fs.writeFileSync(path.join(attachments, 'chart.png'), 'current-image')
    const meta = JSON.parse(fs.readFileSync(backup + '.meta.json', 'utf8')) as {
      attachmentEntries: { vaultName: string }[]
    }
    fs.rmSync(path.join(root, 'backups', 'assets', meta.attachmentEntries[0]!.vaultName))

    let rejected = false
    try {
      restoreBackupAtPath(root, path.basename(backup))
    } catch {
      rejected = true
    }
    assert(rejected, '缺失附件的恢复点必须拒绝恢复')
    assert(fs.readFileSync(path.join(root, 'journal.db'), 'utf8') === 'current-db', '失败后数据库不得改变')
    assert(
      fs.readFileSync(path.join(attachments, 'chart.png'), 'utf8') === 'current-image',
      '失败后当前附件不得改变',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testUnmarkedRecoveryPrefixDirectoryIsNeverGuessedAndDeleted(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-prefix-preserve-'))
  const unknown = path.join(root, '.backup-restore-recovery-user-data')
  const storage = new LibraryStorage(root)
  try {
    fs.mkdirSync(unknown)
    fs.writeFileSync(path.join(unknown, 'keep.txt'), 'keep', 'utf8')
    await storage.open()
    assert(fs.existsSync(path.join(unknown, 'keep.txt')), '没有事务标记时不得按前缀猜测并删除目录')
  } finally {
    storage.release()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testRestoreRejectsDatabaseBytesChangedAfterVerificationWithoutTouchingCurrentLibrary(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-source-changed-'))
  try {
    fs.mkdirSync(path.join(root, 'attachments'), { recursive: true })
    fs.writeFileSync(path.join(root, 'journal.db'), 'verified-backup-db')
    const backup = writeLibraryBackup(
      backupFixture(root, () => ({ tradeCount: 1, strategyCount: 0, files: [] })),
      Date.UTC(2026, 7, 31, 10, 0, 0),
    )!

    fs.writeFileSync(path.join(root, 'journal.db'), 'current-db-must-survive')
    fs.writeFileSync(backup, 'changed-after-verification')

    let rejected = false
    try {
      restoreBackupAtPath(root, path.basename(backup))
    } catch {
      rejected = true
    }
    assert(rejected, '恢复函数自身必须拒绝验证后发生变化的备份数据库')
    assert(
      fs.readFileSync(path.join(root, 'journal.db'), 'utf8') === 'current-db-must-survive',
      '拒绝变化的备份源时不得触碰当前数据库',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testBackupAccountingAndDeletionIncludeDeduplicatedAttachments(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-stats-'))
  try {
    const attachments = path.join(root, 'attachments')
    fs.mkdirSync(attachments, { recursive: true })
    fs.writeFileSync(path.join(root, 'journal.db'), Buffer.alloc(12, 1))
    fs.writeFileSync(path.join(attachments, 'large.png'), Buffer.alloc(40, 2))
    const backup = writeLibraryBackup(
      backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: ['large.png'] })),
      Date.UTC(2026, 6, 13, 9, 0, 0),
    )!

    const stats = getBackupStatsAtPath(root)
    assert(stats.count === 1, '恢复点统计应包含数据库快照')
    assert(stats.totalSize >= 52, '恢复点占用应包含去重附件仓库')

    assert(deleteBackupAtPath(root, path.basename(backup)), '应能删除恢复点')
    assert(getBackupStatsAtPath(root).count === 0, '删除后恢复点数量应归零')
    assert(
      fs.readdirSync(path.join(root, 'backups', 'assets')).length === 0,
      '没有恢复点引用后应清理附件副本',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testBackupRestoreProtectsDatabaseManifestAndOriginalAttachments(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-'))
  try {
    const attachments = path.join(root, 'attachments')
    fs.mkdirSync(attachments, { recursive: true })
    fs.writeFileSync(path.join(root, 'journal.db'), Buffer.from('snapshot-v1'))
    fs.writeFileSync(path.join(root, 'manifest.json'), '{"libraryId":"original"}', 'utf8')
    fs.writeFileSync(path.join(attachments, 'chart.png'), Buffer.from([0, 1, 2, 3, 255]))

    const backup = writeLibraryBackup(
      backupFixture(root, () => ({ tradeCount: 1, strategyCount: 2, files: ['chart.png'] })),
      Date.UTC(2026, 6, 13, 8, 30, 0),
    )
    assert(Boolean(backup), '应成功创建恢复点')

    fs.writeFileSync(path.join(root, 'journal.db'), Buffer.from('snapshot-v2'))
    fs.writeFileSync(path.join(root, 'manifest.json'), '{"libraryId":"changed"}', 'utf8')
    fs.rmSync(path.join(attachments, 'chart.png'))

    const restored = restoreBackupAtPath(root, path.basename(backup!))
    assert(restored, '应成功恢复资料库')
    assert(fs.readFileSync(path.join(root, 'journal.db'), 'utf8') === 'snapshot-v1', '应恢复数据库快照')
    assert(
      fs.readFileSync(path.join(root, 'manifest.json'), 'utf8').includes('original'),
      '应恢复资料库清单',
    )
    assert(
      fs.readFileSync(path.join(attachments, 'chart.png')).equals(Buffer.from([0, 1, 2, 3, 255])),
      '应逐字节恢复原始附件',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testInterruptedBackupRestoreReturnsToTheCompletePreviousLibrary(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-interrupted-'))
  try {
    const recoveryDir = '.backup-restore-recovery-test'
    const recoveryRoot = path.join(root, recoveryDir)
    fs.mkdirSync(path.join(recoveryRoot, 'attachments'), { recursive: true })
    fs.mkdirSync(path.join(root, 'attachments'), { recursive: true })
    fs.writeFileSync(path.join(recoveryRoot, 'journal.db'), 'old-db')
    fs.writeFileSync(path.join(recoveryRoot, 'manifest.json'), 'old-manifest')
    fs.writeFileSync(path.join(recoveryRoot, 'attachments', 'old.png'), 'old-image')
    fs.writeFileSync(path.join(root, 'journal.db'), 'new-db')
    fs.writeFileSync(path.join(root, 'manifest.json'), 'new-manifest')
    fs.writeFileSync(path.join(root, 'attachments', 'new.png'), 'new-image')
    const sha256 = (filePath: string) => createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
    fs.writeFileSync(path.join(root, '.backup-restore.json'), JSON.stringify({
      version: 1,
      recoveryDir,
      hadDatabase: true,
      hadManifest: true,
      databaseSha256: sha256(path.join(recoveryRoot, 'journal.db')),
      manifestSha256: sha256(path.join(recoveryRoot, 'manifest.json')),
      attachmentEntries: [{
        fileName: 'old.png',
        sha256: sha256(path.join(recoveryRoot, 'attachments', 'old.png')),
      }],
    }), 'utf8')

    recoverInterruptedLibraryReplacement(getLibraryPaths(root))

    assert(fs.readFileSync(path.join(root, 'journal.db'), 'utf8') === 'old-db', '中断恢复必须还原旧数据库')
    assert(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8') === 'old-manifest', '中断恢复必须还原旧清单')
    assert(fs.readFileSync(path.join(root, 'attachments', 'old.png'), 'utf8') === 'old-image', '中断恢复必须还原旧附件')
    assert(!fs.existsSync(path.join(root, 'attachments', 'new.png')), '中断恢复不得混入新附件')
    assert(!fs.existsSync(path.join(root, '.backup-restore.json')), '恢复完成后必须清除活动标记')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testInterruptedBackupRestoreRejectsCorruptRecoveryBeforeTouchingCurrentLibrary(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-corrupt-recovery-'))
  try {
    const recoveryDir = '.backup-restore-recovery-corrupt'
    const recoveryRoot = path.join(root, recoveryDir)
    fs.mkdirSync(path.join(recoveryRoot, 'attachments'), { recursive: true })
    fs.mkdirSync(path.join(root, 'attachments'), { recursive: true })
    fs.writeFileSync(path.join(recoveryRoot, 'journal.db'), 'truncated-old-db')
    fs.writeFileSync(path.join(recoveryRoot, 'manifest.json'), 'old-manifest')
    fs.writeFileSync(path.join(root, 'journal.db'), 'current-db')
    fs.writeFileSync(path.join(root, 'manifest.json'), 'current-manifest')
    fs.writeFileSync(path.join(root, 'attachments', 'current.png'), 'current-image')
    fs.writeFileSync(path.join(root, '.backup-restore.json'), JSON.stringify({
      version: 1,
      recoveryDir,
      hadDatabase: true,
      hadManifest: true,
      databaseSha256: createHash('sha256').update('complete-old-db').digest('hex'),
      manifestSha256: createHash('sha256').update('old-manifest').digest('hex'),
      attachmentEntries: [],
    }), 'utf8')

    let error = ''
    try {
      recoverInterruptedLibraryReplacement(getLibraryPaths(root))
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
    }

    assert(error.includes('checksum'), '损坏的恢复副本必须在改写活动库前被拒绝')
    assert(fs.readFileSync(path.join(root, 'journal.db'), 'utf8') === 'current-db', '拒绝损坏副本后当前数据库不得变化')
    assert(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8') === 'current-manifest', '拒绝损坏副本后当前清单不得变化')
    assert(fs.readFileSync(path.join(root, 'attachments', 'current.png'), 'utf8') === 'current-image', '拒绝损坏副本后当前附件不得变化')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testBackupAcceptsReadOnlyOriginalWithoutChangingItsPermissions(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-readonly-backup-'))
  const storage = new LibraryStorage(root)
  const file = path.join(storage.getPaths().attachments, 'readonly.png')
  try {
    await storage.open()
    storage.saveSnapshot(createEmptyPersistedSnapshot())
    storage.importAsset('readonly', 'image/png', Buffer.from('read-only original'))
    fs.chmodSync(file, 0o444)
    const mode = fs.statSync(file).mode
    const backup = writeLibraryBackup(storage)
    assert(backup && (await verifyBackupAtPath(root, backup)).status === 'verified', '只读原图应生成可校验备份')
    assert(fs.statSync(file).mode === mode, '备份不得更改来源权限')
  } finally {
    storage.release()
    if (fs.existsSync(file)) fs.chmodSync(file, 0o600)
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export async function testLaterBackupRepairsSharedContentOnlyAfterProvingTheReplacementBytes(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-vault-repair-'))
  const storage = new LibraryStorage(root)
  const copy = fs.copyFileSync
  try {
    await storage.open()
    storage.saveSnapshot(createEmptyPersistedSnapshot())
    const original = Buffer.from('original')
    storage.importAsset('chart', 'image/png', original)
    const first = writeLibraryBackup(storage)!
    const paths = storage.getPaths()
    const source = path.join(paths.attachments, 'chart.png')
    const name = createHash('sha256').update(original).digest('hex')
    const vault = path.join(paths.backups, 'assets', name)
    const previousMetadata = fs.readFileSync(first + '.meta.json')
    const damaged = Buffer.from('damaged!')
    fs.writeFileSync(vault, damaged)
    fs.copyFileSync = (from, to, flags) => {
      copy(from, to, flags)
      if (from === source) fs.writeFileSync(to, 'bad copy')
    }
    let failed = false
    try { writeLibraryBackup(storage) } catch { failed = true } finally { fs.copyFileSync = copy }
    assert(failed && fs.readFileSync(vault).equals(damaged), '失败的修复不得发布未经校验的同长度字节')
    assert(fs.readdirSync(path.dirname(vault)).join(',') === name, '失败修复应清理临时文件')

    const next = writeLibraryBackup(storage)!
    assert(fs.readFileSync(vault).equals(original), '下一次备份应修复共享副本')
    assert(fs.readFileSync(first + '.meta.json').equals(previousMetadata), '修复不得改写历史备份元数据')
    for (const file of [first, next]) {
      assert((await verifyBackupAtPath(root, file)).status === 'verified', '历史和新备份必须分别通过校验')
    }
    storage.release()
    fs.writeFileSync(source, 'changed!')
    assert(restoreBackupAtPath(root, path.basename(first)), '应可恢复原历史备份')
    assert(fs.readFileSync(source).equals(original), '恢复的附件应逐字节匹配原样本')
  } finally {
    fs.copyFileSync = copy
    storage.release()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export function testBackupKeepsHistoricalBytesWhenAnAttachmentNameIsReused(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-backup-history-'))
  try {
    const attachments = path.join(root, 'attachments')
    fs.mkdirSync(attachments, { recursive: true })
    fs.writeFileSync(path.join(root, 'journal.db'), 'v1')
    fs.writeFileSync(path.join(attachments, 'shared.png'), Buffer.from('first-image'))
    const counts = backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: ['shared.png'] }))
    const first = writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 8, 0, 0))!

    fs.writeFileSync(path.join(root, 'journal.db'), 'v2')
    fs.writeFileSync(path.join(attachments, 'shared.png'), Buffer.from('second-img!'))
    const second = writeLibraryBackup(counts, Date.UTC(2026, 6, 13, 9, 0, 0))!

    assert(restoreBackupAtPath(root, path.basename(first)), '应能恢复较早恢复点')
    assert(
      fs.readFileSync(path.join(attachments, 'shared.png'), 'utf8') === 'first-image',
      '附件文件名复用后仍应恢复旧版本的原始字节',
    )
    assert(restoreBackupAtPath(root, path.basename(second)), '应能恢复较新恢复点')
    assert(
      fs.readFileSync(path.join(attachments, 'shared.png'), 'utf8') === 'second-img!',
      '相同大小的新附件也应恢复到对应版本',
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}
// Quality-Scenario: E-QUIT-BACKUP-FAIL

export function testPendingRestoreSurvivesRotationUntilDismissed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-isolated-retention-'))
  try {
    fs.writeFileSync(path.join(root, 'journal.db'), 'snapshot')
    const source = backupFixture(root, () => ({ tradeCount: 1, strategyCount: 1, files: [] }))
    const backups = path.join(root, 'backups')
    const name = 'journal-2026-07-13-00-00-00-000Z.db'
    writeLibraryBackup(source, Date.UTC(2026, 6, 13))
    protectPendingRestore(name)
    writeLibraryBackup(source, Date.UTC(2026, 6, 14))
    rotateBackups(backups, { maxCount: 1, maxTotalSize: 1 })
    assert(fs.existsSync(path.join(backups, name)), '恢复确认期间不能清除所选备份')
    protectPendingRestore(null)
    rotateBackups(backups, { maxCount: 1 })
    assert(!fs.existsSync(path.join(backups, name)), '取消后按正常保留策略清理')
  } finally {
    protectPendingRestore(null)
    fs.rmSync(root, { recursive: true, force: true })
  }
}
