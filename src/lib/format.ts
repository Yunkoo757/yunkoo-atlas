import { recordDisplayDay } from '@/lib/periods'
import { normalizeCashCurrency } from '@/data/trades'

export function fmtMoney(
  n: number | null | undefined,
  currency: string | null,
  masked = false,
): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—'
  if (masked) return '****'
  const displayValue = Math.abs(n) < 0.005 ? 0 : n
  const sign = displayValue > 0 ? '+' : ''
  const hasFraction = !Number.isInteger(n)
  const options: Intl.NumberFormatOptions = {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  }
  const normalizedCurrency = normalizeCashCurrency(currency)
  if (normalizedCurrency === null) {
    // 未知/非法币种只展示数值，不附加「币种未知」噪音标签；USD 总计排除仍由资格解析负责。
    return `${sign}${displayValue.toLocaleString('en-US', options)}`
  }
  return sign + displayValue.toLocaleString('en-US', {
    ...options,
    style: 'currency',
    currency: normalizedCurrency,
  })
}

export function fmtR(n: number | null | undefined, maximumFractionDigits = 2): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—'
  return (n > 0 ? '+' : '') + n.toLocaleString('en-US', {
    minimumFractionDigits: 1,
    maximumFractionDigits,
  }) + 'R'
}

export function fmtPrice(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 8 })
}

export function fmtDate(iso: string): string {
  const day = recordDisplayDay(iso)
  return day ? `${Number(day.slice(-5, -3))}月${Number(day.slice(-2))}日` : '—'
}

export function fmtDateTime(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return '—'
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** Full metadata label; date-only records must not invent a time. */
export function fmtFullDateTime(iso: string, precision: 'minute' | 'second' = 'minute'): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return fmtDate(iso) === '—' ? '—' : iso
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const minute = `${date.getFullYear()}年${fmtDateTime(iso)}`
  if (precision === 'minute') return minute
  const seconds = String(date.getSeconds()).padStart(2, '0')
  const millis = date.getMilliseconds()
  return `${minute}:${seconds}${millis ? '.' + String(millis).padStart(3, '0') : ''}`
}

export function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
