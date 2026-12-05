import { useEffect, useLayoutEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { useStore } from '@/store/useStore'
import { useShortcutStore } from '@/store/shortcutStore'
import type { Trade } from '@/data/trades'
import { listPathFromPathname, workbenchModeFromPathname } from '@/lib/routeContext'
import {
  rememberableWorkspaceKind,
  resolveWorkspaceNavTarget,
  syncPrimaryWorkspaceMode,
  type WorkspaceKind,
  type WorkspaceRouteMemory,
} from '@/lib/workspaceViews'
import type { ListFilter } from '@/lib/tradeFilters'

/** 浏览交易/案例列表时记住路由，供侧栏入口还原 */
function useWorkspaceMemorySync() {
  const { pathname, search } = useLocation()
  const strategies = useStore((state) => state.strategies)

  useEffect(() => {
    const kind = rememberableWorkspaceKind(pathname)
    const state = useStore.getState()
    const nextMemory = { ...state.display.workspaceMemory }
    let changed = false

    for (const workspaceKind of ['today', 'trade', 'case'] satisfies WorkspaceKind[]) {
      const remembered = nextMemory[workspaceKind]
      if (!remembered || isResolvedMemory(remembered, workspaceKind, strategies)) continue
      delete nextMemory[workspaceKind]
      changed = true
    }

    if (kind) {
      const current = { pathname, search }
      if (isResolvedMemory(current, kind, strategies)) {
        const prev = nextMemory[kind]
        if (prev?.pathname !== pathname || (prev.search ?? '') !== search) {
          nextMemory[kind] = current
          changed = true
        }
      }
    }

    if (kind === 'trade' || kind === 'case') {
      const syncedMemory = syncPrimaryWorkspaceMode(
        nextMemory,
        workbenchModeFromPathname(pathname),
      )
      for (const workspaceKind of ['trade', 'case'] as const) {
        const prev = nextMemory[workspaceKind]
        const next = syncedMemory[workspaceKind]
        if (
          next &&
          (prev?.pathname !== next.pathname || (prev.search ?? '') !== next.search)
        ) {
          nextMemory[workspaceKind] = next
          changed = true
        }
      }
    }

    if (!changed) return
    state.setDisplay({
      workspaceMemory: nextMemory,
    })
  }, [pathname, search, strategies])
}

function isResolvedMemory(
  memory: WorkspaceRouteMemory,
  kind: WorkspaceKind,
  strategies: ReturnType<typeof useStore.getState>['strategies'],
): boolean {
  const resolved = resolveWorkspaceNavTarget(kind, memory, strategies)
  return resolved.pathname === memory.pathname && resolved.search === (memory.search ?? '')
}

export function useListContextSync(filter: ListFilter, orderedItems: readonly Trade[], visible: readonly Trade[],
  collapsedGroups?: ReadonlySet<string>, selectedIds?: ReadonlySet<string>) {
  useWorkspaceMemorySync()
  const filterKey = JSON.stringify(filter)
  const { pathname, search } = useLocation()

  useLayoutEffect(() => {
    const listPath = listPathFromPathname(pathname)
    if (!listPath) return
    const orderedIds = orderedItems.map((trade) => trade.id)
    useShortcutStore.getState().setListContext({
      filter,
      listPath,
      listSearch: search,
      orderedIds,
      visibleIds: visible === orderedItems ? orderedIds : visible.map((trade) => trade.id),
      selectedIds: selectedIds?.size ? [...selectedIds] : undefined,
      collapsedGroups,
    })
  }, [pathname, search, filterKey, orderedItems, visible, collapsedGroups, selectedIds])
}
