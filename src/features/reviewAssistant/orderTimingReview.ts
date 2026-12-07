import type { Trade } from '@/data/trades'
import { stripNoteToPlainText } from '@/lib/tradeDuplicates'
import { chartOrderInstants, entryTimingRule, judgeRuleTiming, timingFillTime, type TimingReading } from './entryTiming'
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

export function timingOrderReview(versions: SystemRuleVersion[], trades: readonly Trade[]) {
  const resolve = historicalRuleResolver(versions)
  const indexed = new Map(versions.map(v=>[v.id,indexSystemRules(v.markdown).excerpts]))
  const ownership=timingOwnershipIndex(trades)
  const findRule=(trade:Trade,navigation:number,versionId:string)=>entryTimingRule(
    indexed.get(versionId) ?? [],stripNoteToPlainText(trade.note),navigation,trade.side)
  const assess=(trade:Trade,navigation:number,readings:TimingReading[],complete:boolean)=>{
    const {ids,unique,openedDay,competing,key}=ownership(trade)
    const at=[...new Set(chartOrderInstants(readings,trade.symbol))]
    const fill=timingFillTime(trade)
    const observed=readings.map(row=>typeof row.orderId==='string' ? row.orderId.trim() : '')
    const linked=unique && readings.length>0 && observed.every(id=>id===ids[0]) &&
      readings.every(row=>row.symbol===trade.symbol)
    const needsLink=competing || ids.length>0 || observed.some(Boolean) || at.some(utc=>utc.slice(0,10)!==openedDay)
    const asOf=linked && at.length===1 ? at[0] : trade.openedAt
    const {version,reason}=resolve(asOf)
    const rule=version && findRule(trade,navigation,version.id)
    const missing:string[]=[]
    if(needsLink && !linked) missing.push('订单归属未核实。请提供本笔的券商订单号（正文可写「订单号：编号」）及每张图上相同的订单号；不同订单的原图请移回对应记录。')
    if(fill && at.some(utc=>Date.parse(utc)>Date.parse(fill))) missing.push('图示挂单晚于登记成交，请核对订单回执的提交、成交时间与时区。')
    if(at.length>1) missing.push('图中出现多个挂单时刻，请用同一订单的回执标明提交日期、时间和时区。')
    if(!version) missing.push(reason)
    else if(!rule) missing.push('请补交易当时适用的导航、执行分支及触发周期条文。')
    if(rule && (!complete || !readings.length)) missing.push('请补挂单当时可读取的原图，显示品种、日期时区、挂单时刻、边界价格和观察区间的连续收盘。')
    if(rule && readings.length){
      const verdict=judgeRuleTiming(readings,trade.symbol,trade.side,fill,rule.frames,linked && at.length===1)
      if(verdict.title==='证据不足')missing.push(verdict.text)
      if(!missing.length)return {version,rule,reason,asOf,ownershipKey:key,verdict}
    }
    return {version,rule,reason,asOf,ownershipKey:key,verdict:{title:'证据不足',text:[...new Set(missing)].join(' ')}}
  }
  return Object.assign(assess, {
    canInspect:(trade:Trade,navigation:number)=>versions.some(version=>findRule(trade,navigation,version.id)),
  })
}
