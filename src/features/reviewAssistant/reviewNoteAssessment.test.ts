import assert from 'node:assert/strict'
import { asksAboutReviewContent } from './reviewNoteAssessment'

export function testReviewJudgmentLanguageKeepsAccountingAndWritingSeparate() {
  for (const q of ['我这单复盘的对么','我的复盘内容是对的吗','复盘逻辑是否合理？','请点评我的复盘正文','复盘写得怎么样']) {
    assert(asksAboutReviewContent(q),q)
  }
  for (const q of ['这笔净盈亏对吗','复盘里记的佣金对吗','补写这笔的复盘正文','查看本周缺复盘的记录']) {
    assert(!asksAboutReviewContent(q),q)
  }
}
