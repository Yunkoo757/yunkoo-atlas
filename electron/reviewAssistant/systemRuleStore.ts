import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { writeFileAtomicallySync } from '../library/atomicFile'
import { indexSystemRules, type SystemRuleVersion } from '../../src/features/reviewAssistant/systemRules'
import { record } from './questionWire'

const versionId = (markdown: string) => createHash('sha256').update(markdown).digest('hex')

export function createSystemRuleStore(file: string) {
  function versions(): SystemRuleVersion[] {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as SystemRuleVersion[]
      if (!Array.isArray(data) || data.some(item => typeof item?.markdown !== 'string' || item.id !== versionId(item.markdown) ||
        typeof item.label !== 'string' || typeof item.fileName !== 'string')) throw new Error()
      return data
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error('本地交易系统无法读取。')
    }
  }

  function read(id?: unknown): SystemRuleVersion | null {
    const saved = versions()
    return (typeof id === 'string' ? saved.find(item => item.id === id) : saved[0]) ?? null
  }

  function save(input: unknown): SystemRuleVersion {
    const { fileName, markdown } = record(input)
    if (typeof markdown !== 'string' || typeof fileName !== 'string' || !/^[^/\\\r\n]{1,160}\.md$/i.test(fileName)) {
      throw new Error('请选择 UTF-8 Markdown 手册。')
    }
    const { declaredVersion } = indexSystemRules(markdown)
    const id = versionId(markdown)
    const saved = versions()
    if (saved[0]?.id === id) return saved[0]
    const version = saved.find(item => item.id === id) ?? { id, fileName, markdown, label: declaredVersion ? `${declaredVersion} 版` : fileName }
    writeFileAtomicallySync(file, JSON.stringify([version, ...saved.filter(item => item.id !== id)]), { encoding: 'utf8', mode: 0o600 })
    return version
  }

  return { read, save, list: versions }
}
