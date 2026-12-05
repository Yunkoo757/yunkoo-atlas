import type { RepairChange } from './recordRepair'

export function RepairChangeTable({ label, changes, masked }: {
  label: string
  changes: readonly RepairChange[]
  masked: boolean
}) {
  return <table className="assistant-repair-changes" aria-label={label}>
    <thead><tr><th scope="col">字段</th><th scope="col">当前值</th><th scope="col">保存后</th></tr></thead>
    <tbody>{changes.map(change => {
      const hideValue = masked && change.label === '登记仓位'
      return <tr key={change.label}>
        <th scope="row">{change.label}</th>
        <td>{hideValue ? '••••' : change.before}</td>
        <td>{hideValue ? '••••' : change.after}</td>
      </tr>
    })}</tbody>
  </table>
}
