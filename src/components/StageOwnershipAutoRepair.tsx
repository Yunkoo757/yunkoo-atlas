import { useMemo, useState } from 'react'
import { useStore } from '@/store/useStore'
import { prepareAutomaticStageOwnership } from '@/lib/stageOwnershipRepair'
import { captureOrganizationSnapshot, repairLibraryStageOwnership } from '@/lib/dataOrganizationService'
import { getStorage } from '@/storage/provider'
import { isElectron } from '@/storage/runtime'
import { userFacingErrorMessage } from '@/lib/userFacingError'
import { Button } from '@/components/ui/Button'
import './StageOwnershipAutoRepair.css'

export function StageOwnershipAutoRepair({ disabled = false, onBusyChange }: { disabled?: boolean; onBusyChange?: (busy: boolean) => void }) {
  const state = useStore()
  const count = useMemo(() => prepareAutomaticStageOwnership(state).count, [state])
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const repair = async () => {
    if (busy || disabled) return
    setBusy(true)
    onBusyChange?.(true)
    try {
      const manifest = await getStorage().getManifest()
      const expected = JSON.stringify(captureOrganizationSnapshot())
      await repairLibraryStageOwnership(expected, manifest.libraryId)
      setFeedback('已归属，备份已保存。')
    } catch (error) { setFeedback(userFacingErrorMessage(error, '自动修复未完成，请重试。')) }
    finally {
      setBusy(false)
      onBusyChange?.(false)
    }
  }
  if (!isElectron() || (!count && !feedback)) return null
  return <div className="stage-ownership-auto">
    {count > 0 && <><Button variant="bordered" busy={busy} disabled={disabled} onClick={() => void repair()}>一键修复 {count} 项</Button><span>按日期归属，操作前自动备份。</span></>}
    {feedback && <span role="status">{feedback}</span>}
  </div>
}
