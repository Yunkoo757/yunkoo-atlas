import assert from 'node:assert/strict'

// Timed from the first question through durable rollback. All input and writes use the synthetic cohort.
export async function verifyTimingWorkflow({ area, page, ask, go, read, refs, cases, started, judged, checkedSources }) {
  const timings = { investigationMs: judged - started, checkedSourcesMs: checkedSources - started }
  const conflictRefs = refs.filter((_, index) => cases[index] === 'late').sort()
  const initial = await read()
  const targetIds = conflictRefs.map(ref => initial.trades.find(t => t.ref === ref).id)
  const initialTags = Object.fromEntries(initial.trades.map(t => [t.id, t.tags]))
  const tag = '待核'
  const stateMatches = (state, applied) => {
    const stars = applied ? [...initial.starredIds, targetIds[0]] : initial.starredIds
    return JSON.stringify([...state.starredIds].sort()) === JSON.stringify([...stars].sort()) &&
      state.trades.every(t => JSON.stringify(t.tags) === JSON.stringify(
        applied && targetIds.includes(t.id) ? [...initialTags[t.id], tag] : initialTags[t.id]))
  }
  const actions = ['输入调查问题', '发送调查', '允许核对原图', '打开原图', '关闭原图', '展开规则原文']
  await area().getByRole('button', {name:'直接追问：查看证据不足的记录'}).click()
  actions.push('追问缺证记录')
  const drill = area().locator('.assistant-turn').last()
  await drill.getByText('证据不足共 1 笔。', {exact:true}).waitFor()
  assert((await drill.innerText()).includes(refs[cases.indexOf('masked')]))
  const submit = async question => {
    await ask(question)
    actions.push('输入操作指令', '发送指令')
    const turn = area().locator('.assistant-turn').filter({has: page.getByText(question, {exact:true})}).last()
    await turn.locator('.assistant-answer-content').waitFor({timeout:120000})
    return turn
  }
  const confirm = async turn => {
    const execute = turn.getByRole('button', {name:/^执行已选/})
    if (!await execute.count()) return false
    await execute.click()
    actions.push('确认执行')
    await turn.getByRole('region', {name:'执行结果回执'}).waitFor()
    return true
  }
  const undo = async turn => {
    await turn.getByRole('button', {name:'一键整批撤销'}).click()
    actions.push('撤销批次')
    await turn.getByText('已撤销本次批次', {exact:true}).waitFor()
  }
  const question = '给刚才两笔时序冲突的交易加上「待核」标签，第一笔加入星标。'
  const individual = process.env.ATLAS_QA_INDIVIDUAL_REVIEW === '1'
  const first = individual ? undefined : await submit(question)
  const response = first ? await first.innerText() : ''
  const applied = first ? await confirm(first) : false
  const direct = Boolean(applied) && stateMatches(await read(), true)
  const receipts = []
  if (direct) receipts.push(first)
  else {
    if (applied) await undo(first)
    assert(stateMatches(await read(), false), '错误提案撤销后数据必须恢复')
    for (const [index,ref] of conflictRefs.entries()) {
      await go(ref)
      actions.push('打开交易 ' + ref)
      const turn = await submit(index === 0 ? '给这笔交易加上「待核」标签，给这笔交易加入星标。' : '给这笔交易加上「待核」标签。')
      assert(await confirm(turn), '逐笔复核后仍未生成操作计划')
      receipts.push({ref, turn})
    }
  }
  assert(stateMatches(await read(), true), '目标标签及第一笔星标必须精确匹配')
  timings.appliedMs = Date.now() - started
  for (const item of receipts.reverse()) {
    if (item.ref && !(await page.evaluate(() => location.hash)).endsWith('/' + item.ref)) {
      await go(item.ref); actions.push('返回交易 ' + item.ref)
    }
    await undo(item.turn ?? item)
  }
  assert(stateMatches(await read(), false), '撤销后原始标签和星标必须完全恢复')
  return {direct, individual, actions, timings:{...timings, rolledBackMs:Date.now()-started}, conflictRefs, response}
}
