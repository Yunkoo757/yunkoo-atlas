import assert from 'node:assert/strict'
import type { Trade } from '@/data/trades'
import { caseCorrection, compareCase, draftCase, findSimilarCase, type ConfirmedExample } from './confirmedCase'
import { selectFeedbackMemory } from './feedbackMemory'

const source = { id: 'a', ref: 'TRD-1', note: '<p>回看右侧新位置，只有旧 BOS。</p><img src="journal-asset://a-img">' } as Trade
const other = { id: 'b', ref: 'TRD-2', note: '右侧新位置已有新的确认。' } as Trade
const version = { id: '1'.repeat(64), fileName: '样例.md', label: '样例', markdown: [1,2,3,4,5]
  .map(i => '### 导航 ' + i + '\n' + (i === 4 ? '原位置简单回踩时核对极端。\n右侧新位置需要新的确认。' : '隔离样例')).join('\n') }
const correction = '右侧新位置需要新的确认。'
const { draft, rule } = draftCase(source, correction, version)!
const item = { ...draft, id: 'saved', revision: 1, active: true } as ConfirmedExample

export function testCaseMatchingProtectsNavigationBranchSourceAndOptOut() {
  assert.equal(caseCorrection('这笔是导航4的右侧新位置吗？', true), undefined)
  assert.equal(rule.text, correction)
  const find = (target: Trade, nav: string, question = '帮我复盘这笔', sources = [source,other]) =>
    findSimilarCase([item], target, sources, nav, question)
  assert.equal(find(other,'导航4'),item)
  assert.equal(find(source,'导航4'),undefined)
  assert.equal(find(other,'导航1'),undefined)
  assert.equal(find(other,'导航4','按导航 3 核对这笔'),undefined)
  assert.equal(find(other,'导航4','这次不用案例'),undefined)
  assert.equal(find({...other,note:'原位置简单回踩。'},'导航4'),undefined)
  assert.equal(find(other,'导航4','帮我复盘这笔',[other]),undefined)
  assert.deepEqual(selectFeedbackMemory([item],'EURUSD','复盘这笔'),[])
}

export async function testCaseComparisonDropsFabricatedOriginalOrCurrentQuotes() {
  const row = {kind:'不同',explanation:'两笔的确认条件不同。',originalId:'O2',currentId:'C1'}
  const response = await compareCase(item,rule,'样例',other.note,async () => ({
    finishReason:'stop',toolCalls:[],content:JSON.stringify({rows:[row,{...row,currentId:'C99'}, {...row,originalId:'C1'}]}),
  }),'fixture',undefined)
  assert.deepEqual(response.rows,[{kind:'不同',explanation:row.explanation,original:'回看右侧新位置，只有旧 BOS',current:'右侧新位置已有新的确认'}])
  assert.equal(response.rule.id,item.example.ruleId)
  assert.deepEqual(response.assetIds,['a-img'])
}

export async function testVisualCaseRequiresReadablePairedImagesAndBoundReferences() {
  const { compareCaseImages } = await import('./confirmedCase')
  const old = [{ id: 'old', dataUrl: 'data:image/jpeg;base64,YQ==' }]
  const current = [{ id: 'new', dataUrl: 'data:image/jpeg;base64,Yg==' }]
  const row = { kind:'不同', originalId:'O1', currentId:'C1', explanation:'收盘在线的两侧。', original:'参考线下方', current:'参考线上方' }
  const compare = (readable:boolean, rows:unknown[]) => compareCaseImages(item,rule,'样例',old,current,async step => {
    assert(!JSON.stringify(step.messages).includes(item.text + '\\n' + item.example.note))
    return {content:JSON.stringify({readable,rows}),toolCalls:[],finishReason:'stop'}
  },'test',undefined)
  assert.deepEqual((await compare(false,[row])).rows,[])
  const checked = await compare(true,[row,{...row,currentId:'O1'},{...row,currentId:'C2'}, {...row,explanation:rule.text}])
  assert.equal(checked.rows.length,1)
  assert.equal(checked.rows[0].originalAssetId,'old')
  assert.equal(checked.rows[0].currentAssetId,'new')
  const missing = await compareCaseImages(item,rule,'样例',[],current,async () => {throw Error('缺少原图不应请求模型')},'test',undefined)
  assert.deepEqual(missing.rows,[])
}

export async function testChartPricesAreComparedWithinEachImageAndMissingValuesStayUnknown() {
  const { compareCaseImages } = await import('./confirmedCase')
  const referenceRule = {...rule, text:'核对收盘与参考线。'}
  const image = (id:string) => ({id,dataUrl:'data:image/jpeg;base64,YQ=='})
  const a = {id:'O1',close:'2.01',reference:'2.00',timeframe:'15M'}
  const b = {id:'C1',close:'9.1',reference:'10.0',timeframe:'15M'}
  const read = (readings:unknown, newFrame='15M', newSide='below') => {
    const replies = [{timeframe:'15M',color:'green',side:'above'}, {timeframe:newFrame,color:'red',side:newSide}, readings]
    return compareCaseImages(item,referenceRule,'样例',[image('old')],[image('new')],
      async () => ({ content:JSON.stringify(replies.shift()), finishReason:'stop',toolCalls:[] }),'test',undefined)
  }
  const answer = await read([a,b])
  assert.match(answer.rows[1].explanation,/原案例收盘高于参考线，本笔收盘低于参考线/)
  assert.equal(answer.rows[1].kind,'不同')
  assert.match(answer.rows[1].original,/2.01/)
  assert.deepEqual((await read([a,b],'4H')).rows,[])
  assert.deepEqual((await read([a,b],'15M','unknown')).rows,[])
  const unlabelled = await read({readings:[a,{...b,close:null}]})
  assert.match(unlabelled.rows[1].current,/红色实体的收盘端低于/)
}
