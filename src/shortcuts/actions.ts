import type { ShortcutActionMeta, ShortcutScope } from '@/shortcuts/types'
import { getDefaultShortcutBinding } from '@/config/defaultProfile'
import { PRIMARY_NAV_LABELS } from '@/lib/sidebarNavContract'

const act = (
  id: string,
  label: string,
  category: ShortcutActionMeta['category'],
  scope: ShortcutScope,
  allowWhenTyping?: boolean,
): ShortcutActionMeta => ({
  id,
  label,
  category,
  scope,
  defaultBinding: getDefaultShortcutBinding(id),
  ...(allowWhenTyping ? { allowWhenTyping: true } : {}),
})

/** 动作名称与作用域在此维护；默认绑定统一来自版本化配置档案。 */
export const SHORTCUT_ACTIONS: ShortcutActionMeta[] = [
  act('global.commandPalette', '命令面板', '通用', 'global'),
  act('global.commandPaletteMod', '备用命令面板', '通用', 'global'),
  act('global.newTrade', '新建交易', '通用', 'global'),
  act('global.newCase', '新建案例', '通用', 'global'),
  act('global.undo', '撤销', '通用', 'global'),
  act('global.redo', '重做', '通用', 'global'),
  act('global.closeOverlay', '关闭弹层', '通用', 'overlay', true),
  act('global.newQuickNote', '新建随记', '通用', 'global'),
  act('global.toggleFullscreen', '切换应用全屏', '通用', 'global', true),
  act('global.toggleSidebar', '折叠或展开左侧导航', '导航', 'global'),
  act('global.toggleReviewAssistant', '复盘助手', '通用', 'global'),

  act('nav.list', PRIMARY_NAV_LABELS.trades, '导航', 'navigation'),
  act('nav.reviewCases', PRIMARY_NAV_LABELS.reviewCases, '导航', 'navigation'),
  act('nav.backtests', '回测项目', '导航', 'navigation'),
  act('nav.quickNotes', '随记', '导航', 'navigation'),
  act('nav.weeklyReview', PRIMARY_NAV_LABELS.weeklyReview, '导航', 'navigation'),
  act('nav.reviewSession', PRIMARY_NAV_LABELS.reviewSession, '导航', 'navigation'),
  act('nav.dashboard', PRIMARY_NAV_LABELS.dashboard, '导航', 'navigation'),
  act('nav.active', '显示进行中交易', '交易日志', 'navigation'),
  act('nav.favorites', '显示星标交易', '交易日志', 'navigation'),
  act('nav.missed', '显示错过机会', '交易日志', 'navigation'),
  act('nav.sim', '切换到模拟盘记录', '交易日志', 'navigation'),
  act('nav.strategies', '管理策略', '设置', 'navigation'),
  ...Array.from({ length: 9 }, (_, index) =>
    act(`nav.strategySlot${index + 1}`, `左侧第 ${index + 1} 个策略`, '策略导航', 'navigation'),
  ),

  act('view.list', '切换到列表视图', '列表 / 看板', 'list'),
  act('view.board', '切换到看板视图', '列表 / 看板', 'list'),
  act('trade.prev', '上一条记录', '交易 / 案例详情', 'detail'),
  act('trade.next', '下一条记录', '交易 / 案例详情', 'detail'),
  act('trade.backToList', '返回列表', '交易 / 案例详情', 'detail'),
  act('trade.toggleProperties', '展开 / 收起属性栏', '交易 / 案例详情', 'detail'),
  act('trade.editNote', '聚焦正文', '交易 / 案例详情', 'detail'),
  act('list.focusNext', '下一行', '列表 / 看板', 'list'),
  act('list.focusPrev', '上一行', '列表 / 看板', 'list'),
  act('list.openFocused', '打开选中行', '列表 / 看板', 'list'),
  act('list.selectAll', '全选', '列表 / 看板', 'list'),
  act('list.clearSelection', '清空选择', '列表 / 看板', 'list'),
  act('list.toggleFilters', '打开或关闭筛选器', '列表 / 看板', 'list'),

  act('reviewSession.unfamiliar', '还没掌握', '随机复盘', 'reviewSession'),
  act('reviewSession.recheck', '基本理解', '随机复盘', 'reviewSession'),
  act('reviewSession.mastered', '已经掌握', '随机复盘', 'reviewSession'),
  act('reviewSession.skip', '下一条', '随机复盘', 'reviewSession'),
  act('reviewSession.back', '撤销上次评估并返回', '随机复盘', 'reviewSession'),
  act('reviewSession.exit', '退出复盘', '随机复盘', 'reviewSession'),

  act('image.prev', '上一张图片', '图片', 'lightbox', true),
  act('image.next', '下一张图片', '图片', 'lightbox', true),
  act('image.close', '关闭图片预览', '图片', 'lightbox', true),
  act('image.reset', '重置图片大小', '图片', 'lightbox', true),
]

export const SHORTCUT_ACTION_MAP = new Map(
  SHORTCUT_ACTIONS.map((a) => [a.id, a]),
)

export function getActionMeta(id: string): ShortcutActionMeta | undefined {
  return SHORTCUT_ACTION_MAP.get(id)
}
