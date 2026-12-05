import type { Trade } from '@/data/trades'
import { PERIOD_LABELS, isValidPeriodSlug } from '@/lib/periods'
import { listPathFromPathname } from '@/lib/routeContext'
import { getActiveWorkspaceView } from '@/lib/workspaceViews'
import type { ListNavigationContext } from '@/shortcuts/types'
import type { AssistantScope } from './conversationEvidence'
import type { ReviewAssistantTarget } from './reviewTarget'

export function assistantPageScope(input: {
  location: { pathname: string; search: string }
  list: ListNavigationContext | null
  record?: Pick<Trade, 'id'>
  week: ReviewAssistantTarget
  today: string
  hideClosed: boolean
}): AssistantScope {
  const { location, list, record, week, today, hideClosed } = input
  if (record) return { kind: 'record', tradeId: record.id, librarySession: week.librarySession }
  const listPath = listPathFromPathname(location.pathname)
  const published = listPath && list?.listPath === listPath && list.listSearch === location.search ? list : null
  const isCases = listPath === '/review-cases' || listPath?.startsWith('/review-cases/')
  if (listPath && (listPath === '/list' || isCases || listPath.startsWith('/strategy/') ||
    (listPath.startsWith('/period/') && isValidPeriodSlug(listPath.slice('/period/'.length))))) {
    const search = new URLSearchParams(location.search)
    const period = search.get('period') ?? (listPath.startsWith('/period/') ? listPath.slice('/period/'.length) : null)
    const periodLabel = period && isValidPeriodSlug(period) ? PERIOD_LABELS[period] : undefined
    const view = getActiveWorkspaceView(isCases ? 'case' : 'trade', listPath, location.search)
    const mode = isCases ? 'cases' : 'journal'
    const title = isCases ? '案例库' : '交易日志'
    const qualifier = periodLabel ?? (view?.id === 'all' ? undefined : view?.label)
    search.sort()
    const stage = search.get('liveStage')
    const currentStage = isCases || (stage && stage !== 'current') ? '' : week.stageId
    return {
      kind: 'workbench', mode, librarySession: week.librarySession,
      key: JSON.stringify([listPath, search.toString(), currentStage, hideClosed, period || search.get('range') ? today : '']),
      label: qualifier ? `${title} · ${qualifier}` : title,
      visibleIds: published ? published.visibleIds ?? published.orderedIds : null,
    }
  }
  return { kind: 'week', mode: 'weekly-trades', target: week, symbol: '' }
}
