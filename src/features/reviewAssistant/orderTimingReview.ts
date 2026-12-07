import type { Trade } from '@/data/trades'
import { stripNoteToPlainText } from '@/lib/tradeDuplicates'
import { chartOrderInstants, documentedSubmissionInstants, entryTimingRule, timingPriceObservation, judgeRuleTiming, timingFillTime, type TimingReading } from './entryTiming'
import { historicalRuleResolver, indexSystemRules, type SystemRuleVersion } from './systemRules'

/** Only labelled broker order IDs are comparable. Execution IDs and Atlas record references have different namespaces. */
export function recordedOrderIds(trade:Trade) {
  const text=stripNoteToPlainText(trade.note)
  const matches = Array.from(text.matchAll(/(?:订单号|挂单号|order\s*(?:id|ticket))\s*[:：#]\s*([A-Za-z0-9][A-Za-z0-9._-]{0,79})(?=$|[\s，。,;；<])/gi), match => match[1])
  return [...new Set(matches.filter(id => !/^(?:unknown|null|none|unavailable|n[.-]?a)$/i.test(id)))]
}

export function timingOwnershipIndex(trades: readonly Trade[]) {
  const owners = new Map<string,Set<string>>(), days = new Map<string,Set<string>>()
  const dayKey=(trade:Trade,day:string)=>JSON.stringify([trade.tradeKind,trade.symbol.trim().toUpperCase(),day])
  const add=(map:Map<string,Set<string>>,key:string,id:string)=>{
    const set=map.get(key) ?? new Set<string>();set.add(id);map.set(key,set)
  }
  for(const t of trades){
    if(t.deletedAt) continue
    for(const id of recordedOrderIds(t))add(owners,id,t.id)
    const stamp=Date.parse(t.openedAt)
    if(Number.isFinite(stamp))add(days,dayKey(t,new Date(stamp).toISOString().slice(0,10)),t.id)
  }
  return (trade:Trade)=>{
    const ids=recordedOrderIds(trade)
    const opened=Date.parse(trade.openedAt)
    const openedDay=Number.isFinite(opened)?new Date(opened).toISOString().slice(0,10):''
    const competing=(days.get(dayKey(trade,openedDay))?.size ?? 0)>1
    const matchingOwners=owners.get(ids[0])
    const unique=ids.length===1 && matchingOwners?.size===1 && matchingOwners.has(trade.id)
    return {ids,unique,openedDay,competing,key:JSON.stringify([ids,unique,competing])}
  }
}

// An obscured image is never used to establish ownership. An independently legible copy
// can replace it only when the visible chart coordinates and prices agree.
function coveredByReceipt(row: TimingReading, other: TimingReading, ticket: string, symbol: string) {
  if (row.ticketConflict || other === row || other.orderId !== ticket || other.symbol !== symbol || !row.frame ||
      row.symbol !== symbol || row.frame !== other.frame || row.zone !== other.zone ||
      row.date !== other.date || row.submitted !== other.submitted || row.captured !== other.captured ||
      (row.submittedDate ?? row.date) !== (other.submittedDate ?? other.date) ||
      !chartOrderInstants([other],symbol).length || !Array.isArray(other.bars) || !other.bars.length ||
      !other.start || !Number.isFinite(Number(other.floor)) || Number(other.floor) <= 0) return false
  if (row.orderId != null && row.orderId !== ticket) return false
  // A visible fragment can rule a receipt out; it never establishes the identity.
  if (typeof row.orderFragment === 'string' && !ticket.includes(row.orderFragment)) return false
  if (row.floorFragment != null && Math.trunc(Number(other.floor))!==row.floorFragment) return false
  if (row.orderId && row.floor != null) return false
  if (row.start != null && row.start !== other.start || row.startDate != null && row.startDate !== other.startDate ||
      row.floor != null && Number(row.floor) !== Number(other.floor)) return false
  const closes = other.bars
  return row.bars == null || (Array.isArray(row.bars) && row.bars.every(bar =>
    bar && closes.some(value => value && value.time === bar.time &&
      (value.date ?? other.date) === (bar.date ?? row.date) && (bar.close == null || Number(bar.close) === Number(value.close)))))
}

export function timingOrderReview(versions: SystemRuleVersion[], trades: readonly Trade[]) {
  const resolve = historicalRuleResolver(versions)
  const indexed = new Map(versions.map(v=>[v.id,indexSystemRules(v.markdown).excerpts]))
  const ownership=timingOwnershipIndex(trades)
  const findRule=(trade:Trade,navigation:number,versionId:string)=>entryTimingRule(
    indexed.get(versionId) ?? [],stripNoteToPlainText(trade.note),navigation,trade.side)
  const assess=(trade:Trade,navigation:number,readings:TimingReading[],complete:boolean)=>{
    const {ids,unique,openedDay,competing,key}=ownership(trade)
    const omitted = new Set(unique ? readings.filter(row =>
      readings.some(other => coveredByReceipt(row,other,ids[0],trade.symbol))) : [])
    const evidence = readings.filter(row => !omitted.has(row))
    const at=documentedSubmissionInstants(evidence,trade.symbol)
    const fill=timingFillTime(trade)
    const observed=evidence.map(row=>typeof row.orderId==='string' ? row.orderId.trim() : '')
    const linked=unique && evidence.length>0 && observed.every(id=>id===ids[0]) &&
      evidence.every(row=>row.symbol===trade.symbol)
    const needsLink=competing || ids.length>0 || observed.some(Boolean) || at.some(utc=>utc.slice(0,10)!==openedDay)
    const chartOnly=!at.length && evidence.length>0 && evidence.every(row=>!row.submitted)
    const uncertainDate=(!at.length && evidence.length>0 && versions.length>1) || at.length>1 || (!at.length && evidence.some(row=>row.submissionDatePending))
    const asOf=uncertainDate ? '' : at[0] ?? trade.openedAt
    const resolved=uncertainDate
      ? {version:undefined,reason:'无法确定当时适用的手册。请补同一订单的提交日期、时间、时区及挂单时的原图，截图日期与挂单日期需分别可读。'}
      : resolve(asOf)
    const {version}=resolved
    const reason=needsLink && !linked && at.length===1 ? '若此图确属本笔，按图示提交日核对：'+resolved.reason : resolved.reason
    const rule=version && findRule(trade,navigation,version.id)
    const missing:string[]=[]
    if(needsLink && !linked) missing.push('订单归属未核实。请提供本笔的券商订单号（正文可写「订单号：编号」）及显示相同订单号的原图。若编号被遮挡，可将同一时点的完整回执补入正文；不同订单的原图请移回对应记录。')
    if(fill && at.some(utc=>Date.parse(utc)>Date.parse(fill))) missing.push('图示挂单晚于登记成交，请核对订单回执的提交、成交时间与时区。')
    if(at.length>1) missing.push('图中出现多个挂单时刻。')
    if(!version) missing.push(reason)
    if(chartOnly) missing.push('请提供挂单时标明'+(trade.side==='short'?'Demand 下沿':'Supply 上沿')+'的原图，并用数据窗口显示观察起点到挂单时刻的连续收盘时间和价格。')
    else if(!rule) missing.push('请补交易当时适用的导航、执行分支及触发周期条文。')
    if(rule && (!complete || !readings.length)) missing.push('请补挂单当时可读取的原图，显示品种、日期时区、挂单时刻、边界价格和观察区间的连续收盘。')
    if(rule && readings.length){
      const verdict=judgeRuleTiming(evidence,trade.symbol,trade.side,fill,rule.frames,linked && at.length===1)
      if(verdict.title==='证据不足')missing.push(verdict.text)
      if(!missing.length)return {version,rule,reason,asOf,ownershipKey:key,omitted,verdict}
    }
    const visible=[...new Set(evidence.map(row=>timingPriceObservation(row,trade.side,trade.symbol,unique?ids[0]:undefined)).filter(Boolean))]
    if(visible.length) missing.push('原图可读：'+visible.join('、')+'。')
    return {version,rule,reason,asOf,ownershipKey:key,omitted,verdict:{title:'证据不足',text:[...new Set(missing)].join(' ')}}
  }
  return Object.assign(assess, {
    framesFor:(trade:Trade,navigation:number)=>[...new Set(versions.flatMap(version=>findRule(trade,navigation,version.id)?.frames ?? []))].sort((a,b)=>a-b),
  })
}
