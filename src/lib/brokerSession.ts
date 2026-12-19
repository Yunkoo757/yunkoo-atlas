import { isCanonicalIsoInstant } from './isoInstant'
import type { SessionPresetValue } from './tradeView'

function localClock(timeZone: string) {
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', hourCycle: 'h23' })
  return (date: Date) => {
    const parts = clock.formatToParts(date)
    const day = parts.find(part => part.type === 'weekday')?.value
    return day === 'Sat' || day === 'Sun' ? -1 : Number(parts.find(part => part.type === 'hour')?.value)
  }
}

const londonHour = localClock('Europe/London')
const newYorkHour = localClock('America/New_York')
const tokyoHour = localClock('Asia/Tokyo')

// 复盘标签采用当地时间。重叠时段优先标记开收盘窗口，其余按较晚开盘的市场归类。
export function brokerSession(openedAt: string | null): SessionPresetValue | undefined {
  if (!isCanonicalIsoInstant(openedAt)) return undefined
  const date = new Date(openedAt)
  const london = londonHour(date)
  const ny = newYorkHour(date)
  if (ny === 8) return 'New York Open'
  if (ny === 16) return 'New York Close'
  if (london === 8) return 'London Open'
  if (london === 16) return 'London Close'
  if (ny >= 9 && ny < 16) return 'New York'
  if (london >= 9 && london < 16) return 'London'
  const tokyo = tokyoHour(date)
  return tokyo >= 9 && tokyo < 18 ? 'Asia' : 'Out of Session'
}
