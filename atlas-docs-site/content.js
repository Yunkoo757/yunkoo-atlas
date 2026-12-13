// Chapter IDs, answer values and exercise names are also keys in saved browser progress.
function chapter({ id, title, objective, searchDescription, tags, observe, operate, understand, quiz, ...rest }, index) {
  const [heading, body, productView, demo] = observe;
  const [action, instruction, prompt] = operate;
  const [summary, explanation, illustration, secondView] = understand;
  const [question, choices, correct, reason] = quiz;
  return {
    id, title, navLabel: title, objective, searchDescription, tags, ...rest,
    number: String(index + 1).padStart(2, '0'),
    kind: rest.kind ?? 'main',
    steps: [
      { id: 'observe', type: 'observe', title: heading, body, productView, demo },
      { id: 'operate', type: 'operate', title: instruction, body: [prompt], action },
      { id: 'understand', type: 'understand', title: summary, body: explanation, demo: illustration, productView: secondView },
      {
        id: 'confirm', type: 'quiz', title: question, question, explanation: reason,
        options: choices.map(([value, label]) => ({ value, label, correct: value === correct })),
      },
    ],
  };
}

export const lessons = [
  {
    id: 'orientation',
    title: '认识 Atlas',
    objective: '从建立本地资料库开始，把交易、截图和复盘保存在一起。',
    searchDescription: '初次使用、创建资料库与打开已有资料库',
    tags: ['安装', '入门', '本地数据', '工作区', 'journal.db'],
    observe: [
      '第一次打开桌面客户端',
      [
        '在欢迎页选择一个专用的本地空文件夹，点击「在此创建新资料库」。如果已有资料库，选中包含 journal.db 和附件的原目录，点击「打开已有资料库」。',
        '进入「交易日志」就能开始记录。下面的练习只使用示例数据，进度保存在当前浏览器。',
      ],
      'journal',
    ],
    operate: ['intent', '你最想解决哪个问题？', '选一个方向，看看如何用同一笔交易练习。'],
    understand: [
      '一笔记录可以用三次',
      [
        '盘中先写下一句话，盘后补充执行结果和复盘正文。遇到值得反复看的情况，再从原交易中提炼案例。',
        '下次打开案例时，可以回到来源交易，比对当时的截图和现在的判断。',
      ],
      'flow',
    ],
    quiz: [
      '盘中时间有限，怎样开始第一笔记录？',
      [['fill-every-field', '等所有信息和复盘总结都齐了再建记录'], ['record-evidence', '先写关键事实或留一张截图，盘后再补充'], ['watch-dashboard', '先在统计分析中录入当天的总盈亏']],
      'record-evidence',
      '「新建交易」支持一句话和截图，后续可以打开这笔交易继续补充。',
    ],
  },
  {
    id: 'record-first-trade',
    title: '记录第一笔交易',
    objective: '选择品种、方向、记录类型和策略，保存一条能继续补充的计划。',
    searchDescription: '新建交易、实盘与模拟盘、计划中和错过机会',
    tags: ['记录交易', '交易日志', '交易日期', '止损价', '持仓中', '入场价'],
    observe: [
      '从交易日志新建交易',
      [
        '在「交易日志」点击侧栏上方的「新建交易」。选好品种和方向，核对记录类型与策略。可以写一句话，也可以把截图拖进窗口或直接粘贴。',
        '打开「更多信息」可调整交易日期、状态、波段级别和交易时段。若只观察到机会却未参与，选择「错过机会」，然后点击「保存记录」。',
      ],
      'journal',
    ],
    operate: ['recordFields', '试填一条交易计划', '每组各选一项。这里练习的是表单中的四项选择，日期沿用当天。'],
    understand: [
      '保存后，先检查记录类型',
      [
        '实盘和模拟盘有不同的统计范围。在列表里打开你保存的记录，核对品种、方向和策略，成交后再补充价格与仓位。',
        '计划尚未执行时，保留「计划中」。交易结束后再根据实际情况填写结果和平仓时间。',
      ],
      'record-state',
    ],
    quiz: [
      '计划已写好，尚未成交，该怎样保存？',
      [['avoid-data', '把尚未发生的交易标成保本'], ['reduce-friction', '保留计划和已有信息，成交后再补充'], ['only-profit', '先填一个预期盈亏作为实际结果']],
      'reduce-friction',
      '计划和实际结果分开记录，能避免把尚未发生的交易算进复盘。',
    ],
  },
  {
    id: 'enrich-trade',
    title: '补充交易详情',
    objective: '让一张截图、一段正文和可筛选的属性各有用处。',
    searchDescription: '属性栏、盘面摘要、正文与截图',
    tags: ['复盘模板', '时间', '标签', '附件', '补充信息', '交易数据'],
    observe: [
      '打开列表中的一笔交易',
      [
        '在详情页的正文里写下当时看到的情况，粘贴对应截图。展开右侧属性栏，核对方向、状态、策略和标签。',
        '在「时间」里检查开仓与平仓时间。若要按周或按月回看，准确的平仓日期尤其重要。',
      ],
      'detail',
    ],
    operate: ['detailFields', '为截图补一句说明', '展开属性栏，在正文中写下当时看到的事实，再打开「补充信息」。'],
    understand: [
      '把要筛选的内容放进属性',
      [
        '例如，想回看同一种策略的所有交易，就在策略属性中选择对应项。想解释为什么在这里入场，就把判断过程写到正文里。',
      ],
      'detail-roles',
    ],
    quiz: [
      '哪些内容适合放进可筛选的属性？',
      [['market-story', '对当天价格变化的解释'], ['status-direction', '交易状态与方向'], ['next-action', '下次遇到相同情况，准备怎样改进']],
      'status-direction',
      '属性可以用于筛选和归类。更长的判断过程可以结合截图写在正文里。',
    ],
  },
  {
    id: 'complete-review',
    title: '完成单笔复盘',
    objective: '对照原计划和执行记录，写下一个下次能检验的改进动作。',
    searchDescription: '待完善、补充结果、完成复盘与追记',
    tags: ['已复盘', '错因', '盈亏', '复盘正文', 'R 倍数'],
    observe: [
      '找出当时的计划和实际执行',
      [
        '打开已平仓的记录，先核对结果。若提示结果待补，请先填写盈亏或 R 倍数。错过的机会也可以单独复盘。',
        '在复盘正文里补充文字或截图，点击「完成复盘」。只有空模板标题时，请补充实际内容。以下用两句话示范。',
      ],
      null, 'review-editor',
    ],
    operate: ['reviewFields', '写下事实和下一次动作', '用第一句描述发生了什么，第二句写下下次要核对的动作，然后点击「完成复盘」。'],
    understand: [
      '如何读懂「已复盘」',
      ['这个标记表示这笔记录已完成复盘。盈亏仍取决于实际交易结果。后来有了新认识，可以在详情页补充追记。'],
      null, 'detail',
    ],
    quiz: [
      '标记「已复盘」意味着什么？',
      [['approved-trade', '系统认可这次决策'], ['processed', '这条记录已经完成复盘，可以回看'], ['added-profit', '这笔交易会作为盈利计入统计']],
      'processed',
      '完成复盘会更新复盘状态，原交易的执行结果保持不变。',
    ],
  },
  {
    id: 'quick-notes',
    title: '随记与反思',
    searchDescription: '新建随记、置顶、搜索与转为交易或案例',
    searchFirst: true,
    objective: '没有成交时，也可以把盘中观察、情绪和截图留给盘后回看。',
    tags: ['随记操作', '交易纪律', '转为交易', '转为案例'],
    observe: [
      '把当下的想法先记下来',
      [
        '在侧栏「我的空间」打开「随记」，点击「新建随记」。写下当时的情境和想法，也可以粘贴截图。标题里放一个容易搜到的关键词。',
        '对需要反复提醒自己的内容，点击标题旁的「置顶随记」。之后也可以用「搜索随记」找回这条记录。',
      ],
      'notes',
    ],
    operate: ['sourceMapping', '给一段观察找个位置', '今天没有成交，也没有具体的入场计划，只想记下自己反复看盘时的感受。你会选哪一种记录？'],
    understand: [
      '从随记整理出下一步',
      [
        '打开「随记操作」，选择「转为交易」整理成交易计划，或选择「转为案例」整理成案例草稿。确认品种、方向等信息后再保存。',
        '只想留下一段反思，也可以继续保留在随记里。随记本身不计入交易统计。',
      ],
      'note-actions',
    ],
    quiz: [
      '没有成交，只想记录情绪和观察，该怎样处理？',
      [['note', '写进随记，留下当时的情境'], ['trade', '新建一笔已平仓的实盘交易'], ['skip', '必须等下一次成交才能记录']],
      'note',
      '随记能保存独立的文字和截图。等想法具体之后，再决定是否转成计划或案例。',
    ],
  },
  {
    id: 'case-library',
    title: '整理案例库',
    searchDescription: '提炼为案例、来源交易、错题与案例看板',
    objective: '从原交易里提炼出一个值得再看的问题，随时回查当时的记录。',
    tags: ['重点案例', '错过案例', '待复看', '已掌握', '新建案例'],
    observe: [
      '从原交易提炼案例',
      [
        '在交易列表或详情页打开操作菜单，选择「提炼为案例」。新案例会保留来源交易和提炼时的原始内容，案例正文留给你写新的总结。',
        '进入「案例库」，用「重点案例」「错题」或「错过案例」找回同类记录。也可以直接「新建案例」。',
      ],
      'cases',
    ],
    operate: ['caseLink', '查看案例来自哪笔交易', '先点击「提炼为案例」，再从生成的示例案例中查看原交易。'],
    understand: [
      '用看板对照同一类问题',
      [
        '在案例库切换到看板，比较不同记录里的判断依据。打开从交易提炼的案例，展开「来源复盘」查看原来的正文，也可以点击原交易编号回到交易详情。',
        '错过的机会单独整理到「错过案例」，不会因为有错因标签就同时出现在「错题」里。',
      ],
      null, 'board',
    ],
    quiz: [
      '从交易提炼的案例为什么保留来源？',
      [['duplicate', '让原交易的结果再计算一次'], ['trace', '便于对照当时的记录和后来的总结'], ['hide', '隐藏原交易中未补充的信息']],
      'trace',
      '你可以在案例里单独写总结，需要核对时再回到原交易。',
    ],
  },
  {
    id: 'read-statistics',
    title: '读懂统计分析',
    objective: '先确认阶段、记录类型和统计周期，再查看胜率、盈亏与 R 倍数。',
    searchDescription: '实盘阶段、统计周期、平仓日期与查看交易',
    tags: ['全部记录', '分析范围', '模拟盘', '胜率', '报告币种'],
    observe: [
      '先看数字来自哪组记录',
      [
        '在「统计分析」核对实盘阶段、记录类型和统计周期。切换到「全部记录」会合并所选范围内符合条件的实盘与模拟盘交易。',
        '点击「查看交易」核对明细。若出现日期待补提示，可用「补平仓日期」定位记录，核对真实日期后再填写。',
      ],
      'stats',
    ],
    operate: ['statsScope', '比较同一个周期的三个范围', '选择一个范围，观察示例交易数量、胜率和总 R 的变化。'],
    understand: [
      '解释统计中的差异',
      [
        '实盘阶段只限制实盘记录。切换到模拟盘时，样本可能来自不同的时间。按周期核对时，请检查平仓时间、结果和阶段归属。',
        '错过的机会单独记录，不作为一次实盘亏损。案例与回测项目也不会重复计入实盘绩效。',
      ],
      'stats-reading',
    ],
    quiz: [
      '比较两次统计的胜率，先检查什么？',
      [['color', '数字是否显示为绿色'], ['range', '阶段、记录类型、周期和样本数量'], ['compare', '哪一个数字更高']],
      'range',
      '先对齐统计范围，再查看参与计算的交易明细，才能解释数字为什么变化。',
    ],
  },
  {
    id: 'review-loop',
    title: '周期与随机复盘',
    objective: '每周整理一项可以检验的改进，再用随机复盘回看旧案例。',
    searchDescription: '周复盘、下周行动、随机范围与案例掌握度',
    tags: ['周期复盘', '随机复盘', '年度趋势', '历史阶段', '基本理解', '周复盘历史'],
    observe: [
      '先完成一篇周复盘',
      [
        '在「周期复盘」核对周范围和实盘阶段，浏览本周交易，写下本周判断。完成执行、风控、情绪三项自评，填好下周行动和验收标准。',
        '点击「完成本周复盘」后，指标保留完成时的数值。若要按当前数据更新，可重新打开这篇复盘，再次确认后完成。',
      ],
      'period',
    ],
    operate: ['reviewRating', '给一个旧案例评估掌握度', '试想刚读完一个案例，能解释当时的判断，但下周还想再重看。选择一档，查看它对复看安排的影响。'],
    understand: [
      '在随机复盘里选择范围',
      [
        '打开「随机复盘」，选择「只看案例」练习掌握度，或从「全部内容」「亏损日志」等范围抽取记录。开始前可核对本轮可用数量。',
        '案例有三档掌握度。普通交易只记录本轮浏览进度，想反复练习时可先提炼为案例。',
      ],
      null, 'random',
    ],
    quiz: [
      '哪一项适合在随机复盘中完成？',
      [['weekly-summary', '填写下周行动与验收标准'], ['single-memory', '回看一条旧案例，评估自己是否掌握'], ['backup', '导出整份资料库备份']],
      'single-memory',
      '周期复盘把一周的交易放在一起看，随机复盘可以逐条回忆与评估案例。',
    ],
  },
  {
    id: 'special-records',
    kind: 'branch',
    title: '模拟、错过与回测',
    objective: '把真实执行、模拟练习和历史回测分别记录，保留各自的统计范围。',
    searchDescription: '实盘、模拟盘、错过机会、随记与回测项目',
    tags: ['记录类型', '参与情况', '历史日期', '模拟参与', '模拟交易'],
    observe: [
      '选择合适的入口',
      [
        '新建交易时，在「记录类型」选择实盘或模拟盘。看到了具体机会但没有执行，可在「更多信息」里把状态设为「错过机会」。',
        '想在历史行情中检验同一套规则，进入「我的空间 → 回测项目 → 新建项目」。填写名称、固定品种、历史开始日期和目标笔数，点击「创建项目」。保存首笔记录后，品种、历史开始和参与规则将固定。',
      ],
      'journal',
    ],
    operate: ['sourceMapping', '比较不同记录方式', '选择一种情境，看看应该在哪个页面记录，以及这条内容是否计入实盘统计。'],
    understand: [
      '区分没有参与和实际亏损',
      [
        '错过机会会留下当时的判断，但不计为实盘亏损。只想写观察时，随记就足够。',
        '点击「新建回测记录」填写历史日期与 R 结果。未参与和未确认结果的记录不计入已确认的目标笔数，值得复习的记录可以提炼为案例。',
      ],
      'source-rule',
    ],
    quiz: [
      '只观察到机会，没有实际执行，怎样看待这条记录？',
      [['loss', '计为一次实盘亏损'], ['review-signal', '保留当时的判断，单独回看'], ['paper', '自动算成模拟盘成交']],
      'review-signal',
      '错过机会可以用来复盘，实际成交与盈亏仍按执行记录统计。',
    ],
  },
  {
    id: 'risk-maintenance',
    kind: 'branch',
    title: '风险与资料库',
    objective: '分清自动备份、完整归档和数据导入，在换电脑前选好保存方式。',
    searchDescription: '风险管理、备份验证、导入、恢复与回收站',
    tags: ['CSV', 'Notion', 'JSON', 'journal.zip', '迁移', '风险基准', '额度'],
    observe: [
      '先检查资料库和备份状态',
      [
        '打开侧栏顶部账户菜单，进入「设置 → 数据」。核对当前资料库，在「自动备份」查看最后可用备份。展开「备份历史」可逐份验证。',
        '换电脑前，在「导出与恢复」里选择「完整备份」，导出 .journal.zip，另存到安全位置。完整归档包含资料库数据和原始图片。',
      ],
      null, 'maintenance-rule',
    ],
    operate: ['maintenanceChoice', '按目的选择维护操作', '点击一项，查看对应的入口和影响。此练习不会读取、导出或恢复任何文件。'],
    understand: [
      '恢复前，确认会替换哪份资料库',
      [
        '从备份历史恢复会替换当前资料库。请核对目标和备份时间，确认已有可用的安全副本。只想合并记录，请展开「导入其他来源」，按来源查看预览。',
        '误删交易时，先去账户菜单的「回收站」查找。要核对交易限制和规则，进入「设置 → 风险管理」，查看风险基准与风险数据核对结果。侧栏额度可按每日、每周或每月展示。',
      ],
      'maintenance-steps',
    ],
    quiz: [
      '换电脑时，希望保留原图和资料库内容，应该带走什么？',
      [['json', '仅导出结构化 JSON'], ['journal', '完整备份 .journal.zip'], ['trash', '回收站中的记录列表']],
      'journal',
      '完整备份包含原始图片和资料库数据。恢复前请再确认当前资料库与归档内容。',
    ],
  },
  {
    id: 'settings-efficiency',
    kind: 'branch',
    title: '设置与快捷键',
    objective: '用命令面板查找常用操作，按平台核对快捷键与更新方式。',
    searchDescription: '快捷键、策略、标签、显示、复盘起稿与更新',
    tags: ['Windows', 'macOS', 'Command', 'Ctrl', '命令面板', '正文模板'],
    observe: [
      '打开命令面板',
      [
        '在桌面客户端点击顶部搜索图标，或使用下方的默认快捷键。输入操作名称，例如「新建交易」，选择对应结果即可进入。',
        '从侧栏顶部账户菜单进入「设置 → 快捷键」，按动作名称或按键搜索。点击当前绑定可录入新按键，按 Esc 取消。想调整正文模板，可到「设置 → 复盘起稿」。',
      ],
      null, 'settings-rule',
    ],
    operate: ['shortcutPractice', '练习用命令面板找操作', '选择桌面平台，再点击「打开命令面板」查看示例。网页上的快捷键只会打开本指南的章节搜索。'],
    understand: [
      '找到桌面版的更新入口',
      [
        '在「设置 → 更新」核对当前版本。Windows 安装版可在此检查更新。macOS 需要从官网下载与你的芯片匹配的安装包，退出客户端后再安装。',
      ],
      'download',
    ],
    quiz: [
      '想快速查找常用操作，先打开哪里？',
      [['random', '随机复盘'], ['command', '命令面板'], ['settings-only', '数据导入向导']],
      'command',
      '命令面板可查找常用操作和导航入口。你也可以在快捷键设置里查看当前绑定。',
    ],
  },
].map(chapter);

export const lessonGroups = [
  { id: 'main', label: '记录与复盘' },
  { id: 'branch', label: '进阶与维护' },
];

const searchOrder = [...lessons].sort((a, b) => Number(Boolean(b.searchFirst)) - Number(Boolean(a.searchFirst)));
const searchIndex = searchOrder.map(lesson => ({
  lesson,
  primary: [lesson.title, lesson.searchDescription, ...lesson.tags].join(' ').toLowerCase(),
  text: [lesson.objective, ...lesson.steps.flatMap(step => [step.title, ...(step.body ?? [])])].join(' ').toLowerCase(),
}));

export function searchLessons(text) {
  const terms = text.trim().toLowerCase().split(/\s+/u);
  return searchIndex
    .filter(({ primary, text }) => terms.every(term => primary.includes(term) || text.includes(term)))
    .sort((a, b) => Number(terms.every(term => b.primary.includes(term))) - Number(terms.every(term => a.primary.includes(term))))
    .map(({ lesson }) => lesson);
}
