import fs from 'node:fs'
import postcss from 'postcss'

const read = (file) => fs.readFileSync(file, 'utf8')
const tokens = read('src/styles/tokens.css')
const globalStyles = read('src/styles/global.css')
const main = read('src/main.tsx')
const iconSize = read('src/icons/iconSize.ts')
const emptyStateStyles = read('src/components/EmptyState.css')
const editorStyles = read('src/editor/Editor.css')
const strategyModalStyles = read('src/components/StrategyFormModal.css')
const statusIconStyles = read('src/components/StatusIcon.css')
const statusIconComponent = read('src/components/StatusIcon.tsx')
const filterBarStyles = read('src/components/ui/FilterBar.css')
const buttonStyles = read('src/components/ui/Button.css')
const quickViewStyles = read('src/components/trades/QuickViewBar.css')
const modalShellStyles = read('src/components/ui/ModalShell.css')
const commandPaletteStyles = read('src/components/CommandPalette.css')
const menuStyles = read('src/components/Menu.css')
const topbarStyles = read('src/components/Topbar.css')
const crumbsStyles = read('src/components/ui/CrumbsNav.css')
const toolbarStyles = read('src/components/ui/Toolbar.css')
const tagPresetStyles = read('src/views/settings/TagPresetsPanel.css')
const settingsLayoutStyles = read('src/views/settings/SettingsLayout.css')
const settingsDataPanel = read('src/views/settings/DataSettingsPanel.tsx')
const dataIOContent = read('src/components/DataIOContent.tsx')
const updatesPanelStyles = read('src/views/settings/UpdatesSettingsPanel.css')
const dioContentStyles = read('src/components/DataIOContent.css')
const symbolsPanel = read('src/views/settings/SymbolsPanel.tsx')
const reviewTemplatesStyles = read('src/views/settings/ReviewTemplatesPanel.css')
const shortcutsViewCss = read('src/views/ShortcutsView.css')
const strategiesViewCss = read('src/views/StrategiesView.css')
const buttonCss = read('src/components/ui/Button.css')
const displayMenuCss = read('src/components/DisplayMenu.css')
const selectCss = read('src/components/ui/Select.css')
const profileSettingsCss = read('src/views/settings/ProfileSettingsPanel.css')
const sidebarStyles = read('src/components/Sidebar.css')
const sidebarComponent = read('src/components/Sidebar.tsx')
const sidebarWorkspaceStyles = read('src/components/sidebar/SidebarWorkspace.css')
const tradeListStyles = read('src/components/trades/TradeList.css')
const tradeListComponent = read('src/components/trades/TradeList.tsx')
const tradesPageModule = read('src/views/TradesPage.tsx')
const appFrameStyles = read('src/components/ui/AppFrame.css')
const listViewStyles = read('src/views/ListView.css')
const boardViewStyles = read('src/views/BoardView.css')
const settingsSurfaceStyles = read('src/views/settings/SettingsLayout.css')
const riskManagementStyles = read('src/views/settings/RiskManagementSettingsPanel.css')
const riskManagementComponent = read('src/views/settings/RiskManagementSettingsPanel.tsx')
const segmentedStyles = read('src/components/ui/SegmentedControl.css')
const tradeDetailLayoutStyles = read('src/components/trades/TradeDetailLayout.css')
const quickNotesStyles = read('src/views/QuickNotesView.css')
const detailStyles = read('src/views/DetailView.css')
const reviewSessionStyles = read('src/views/ReviewSessionView.css')
const trashStyles = read('src/views/TrashView.css')
const weeklyReviewStyles = read('src/views/WeeklyReviewView.css')
const themeLuminanceContract = read('scripts/theme-luminance-contract.mjs')
const packageManifest = JSON.parse(read('package.json'))
const app = read('src/App.tsx')
const tradesPageStart = app.indexOf('function TradesPage(')
const strategyPageMatchers = [
  '\nexport function StrategyPage()',
  '\nfunction StrategyPage()',
]
const tradesPageEnd = strategyPageMatchers
  .map((marker) => app.indexOf(marker, tradesPageStart))
  .find((index) => index > tradesPageStart) ?? -1
const tradesPage =
  tradesPageStart >= 0 && tradesPageEnd > tradesPageStart
    ? app.slice(tradesPageStart, tradesPageEnd)
    : null

const collectFiles = (directory, matcher) => fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const target = `${directory}/${entry.name}`
  return entry.isDirectory() ? collectFiles(target, matcher) : matcher.test(entry.name) ? [target] : []
})
const sourceFiles = collectFiles('src', /\.(?:css|ts|tsx)$/).filter((file) => !file.includes('.test.'))
const completeSource = sourceFiles.map(read).join('\n')
const cssFiles = sourceFiles.filter((file) => file.endsWith('.css'))
const completeCssSource = cssFiles.map(read).join('\n')
const focusDecorations = []
const styleViolations = []
const literalColor = /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lch|lab|oklab|hwb|color)\(|(?:^|[ ,])(white|black|red|green|blue)(?=$|[ ,)])/i
for (const file of cssFiles) {
  const sheet = postcss.parse(read(file), { from: file })
  if (file !== 'src/styles/tokens.css') {
    sheet.walkDecls(decl => {
      const value = decl.value.replace(/url\([^)]*\)/gi, '')
      const isVisual = /^(?:color$|accent-color$|background|border|outline|box-shadow$|text-shadow$|fill$|stroke$|--)/.test(decl.prop)
      if ((isVisual && literalColor.test(value)) ||
        (decl.prop === 'font-size' && /(?:^|[^\w.-])\d*\.?\d+px\b/i.test(value)) ||
        (/^transition(?:-property)?$/.test(decl.prop) && /\ball\b/.test(value))) {
        styleViolations.push(`${file}:${decl.source.start.line} ${decl.prop}: ${decl.value}`)
      }
    })
  }
  sheet.walkRules(rule => {
    if (!rule.selector.includes(':focus')) return
    // The image outline belongs to the selected document node while editing.
    if (file === 'src/editor/Editor.css' && rule.selector.endsWith('img.ProseMirror-selectednode')) return
    rule.walkDecls(decl => {
      if (!/^(?:(?:background|border|outline|text-decoration)(?:-|$)|(?:color|box-shadow|filter|font-weight)$)/.test(decl.prop)) return
      if (decl.prop === 'outline-offset' || (decl.prop === 'outline' && decl.value === 'none')) return
      focusDecorations.push(`${file}:${decl.source.start.line} ${decl.prop}`)
    })
  })
}
const customPropertyDefinitions = new Set(
  [...completeSource.matchAll(/(--[a-z0-9_-]+)["']?\s*:/gi)].map((match) => match[1]),
)
const customPropertyUses = new Set(
  [...completeCssSource.matchAll(/var\((--[a-z0-9_-]+)/gi)].map((match) => match[1]),
)
const undefinedCustomProperties = [...customPropertyUses]
  .filter((property) => !customPropertyDefinitions.has(property))
  .sort()
const selfReferentialCustomProperties = [
  ...completeCssSource.matchAll(/(--[a-z0-9_-]+)\s*:\s*var\(\1(?:\s*,[^)]*)?\)/gi),
].map((match) => match[1])
const checks = [
  [
    'theme luminance evidence command and canonical contracts are registered',
    packageManifest.scripts?.['qa:theme-luminance'] === 'node scripts/qa-theme-luminance.mjs' &&
      ['THEME_LUMINANCE_PAGES', 'THEME_SURFACE_PROBES', 'THEME_TEXT_PROBES', 'THEME_STATE_CONTRACTS']
        .every((name) => themeLuminanceContract.includes(`export const ${name}`)) &&
      ['--surface-app', '--surface-pane', '--surface-elevated', '--text-content-strong', '--text-content-metadata', '--text-content-context', '--text-content-faint']
        .every((token) => tokens.includes(`${token}:`)),
  ],
  [
    'desktop workspaces consume the canonical surface hierarchy',
    appFrameStyles.includes('background: var(--surface-app)') &&
      appFrameStyles.includes('background: var(--surface-pane)') &&
      listViewStyles.includes('background: var(--surface-pane)') &&
      /\.board-scroll\s*\{[^}]*background:\s*var\(--surface-pane\);/s.test(boardViewStyles) &&
      /\.bd-card\s*\{[^}]*background:\s*var\(--surface-elevated\);/s.test(boardViewStyles) &&
      /\.settings-panel\s*\{[^}]*background:\s*var\(--surface-pane\);/s.test(settingsSurfaceStyles),
  ],
  [
    'long-lived desktop splits consume the structural divider role',
    /\.bd-col\s*\{[^}]*border-left:\s*1px solid var\(--border-divider\);/s.test(boardViewStyles) &&
      /\.settings-nav\s*\{[^}]*border-right:\s*1px solid var\(--border-divider\);/s.test(settingsLayoutStyles) &&
      /\.trade-detail-layout \.dv-props\s*\{[^}]*border-left:\s*1px solid var\(--border-divider\);/s.test(tradeDetailLayoutStyles) &&
      /\.quick-notes-list-pane\s*\{[^}]*border-right:\s*1px solid var\(--border-divider\);/s.test(quickNotesStyles),
  ],
  [
    'core page surfaces do not maintain private neutral brightness curves',
    /\.trade-detail-layout \.dv-props\s*\{[^}]*background:\s*var\(--surface-pane\);/s.test(tradeDetailLayoutStyles) &&
      /\.dv-props\s*\{[^}]*background:\s*var\(--surface-pane\);/s.test(detailStyles) &&
      /\.dv-note-load\.is-loading\s*\{[^}]*background:\s*var\(--surface-floating\);/s.test(detailStyles) &&
      /\.quick-notes-list-pane\s*\{[^}]*background:\s*var\(--surface-pane\);/s.test(quickNotesStyles) &&
      /\.review-session-view\s*\{[^}]*background:\s*var\(--surface-pane\);/s.test(reviewSessionStyles) &&
      /\.review-session-stage-option\s*\{[^}]*background:\s*var\(--surface-elevated\);/s.test(reviewSessionStyles) &&
      /\.review-session-assessment\s*\{[^}]*background:\s*var\(--surface-elevated\);/s.test(reviewSessionStyles) &&
      /\.trash-item\s*\{[^}]*border-bottom:\s*1px solid var\(--border-subtle\);/s.test(trashStyles) &&
      /\.wr-shell\s*\{[^}]*background:\s*var\(--surface-pane\);/s.test(weeklyReviewStyles),
  ],
  [
    'cards and floating controls keep carrier-specific interaction states',
    ['--surface-card-hover:', '--surface-menu-hover:', '--surface-menu-pressed:', '--surface-menu-selected:']
      .every((token) => tokens.includes(token)) &&
      /\.bd-card:hover\s*\{[^}]*background:\s*var\(--surface-card-hover\);/s.test(boardViewStyles) &&
      /\.menu-item:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--surface-menu-hover\);/s.test(menuStyles) &&
      /\.menu-item:active:not\(:disabled\)\s*\{[^}]*background:\s*var\(--surface-menu-pressed\);/s.test(menuStyles) &&
      /\.display-toggle:hover\s*\{[^}]*background:\s*var\(--surface-menu-hover\);/s.test(displayMenuCss) &&
      /\.display-item:hover\s*\{[^}]*background:\s*var\(--surface-menu-hover\);/s.test(displayMenuCss) &&
      /\.ui-select-option\.is-active\s*\{[^}]*background:\s*var\(--surface-menu-hover\);/s.test(selectCss) &&
      /\.ui-select-option:active:not\(:disabled\)\s*\{[^}]*background:\s*var\(--surface-menu-pressed\);/s.test(selectCss) &&
      /\.ui-select-option\[aria-selected='true'\]\s*\{[^}]*background:\s*var\(--surface-menu-selected\);/s.test(selectCss),
  ],
  [
    'risk scope inherits shared segmented disabled text and interaction states',
    /<SegmentedControl\s+className="risk-indicator-options"\s+role="radiogroup"/.test(riskManagementComponent) &&
      /\.ui-segmented-option:disabled\s*\{[^}]*color:\s*var\(--text-disabled\);[^}]*cursor:\s*not-allowed;/s.test(segmentedStyles) &&
      segmentedStyles.includes('.ui-segmented-option:hover:not(:disabled)') &&
      !riskManagementStyles.includes('.risk-indicator-options'),
  ],
  ['sidebar width', tokens.includes('--sidebar-width: 244px')],
  [
    'field geometry and anchored menu measurements use their shared roles',
    !/\.ui-(?:select|date)-trigger\s*\{[^}]*padding/.test(selectCss + read('src/components/ui/DatePicker.css')) &&
      selectCss.includes('height: var(--menu-item-height)') &&
      menuStyles.includes('height: var(--menu-item-height)') &&
      read('src/components/ui/Select.tsx').includes("getPropertyValue('--menu-item-height')"),
  ],
  [
    'both text hints and hover previews use the shared tooltip surface',
    ['src/components/ui/Tooltip.tsx', 'src/components/HoverPreview.tsx']
      .every(file => /<PopoverSurface\b[^>]*kind="tooltip"/s.test(read(file))),
  ],
  ['Tab preserves desktop control appearance' + (focusDecorations.length ? ' (' + focusDecorations.join(', ') + ')' : ''), focusDecorations.length === 0],
  [
    'sidebar navigation keeps the measured hierarchy',
    sidebarStyles.includes('--sb-text: var(--text-nav-rest)') &&
      sidebarStyles.includes('--sb-text-hover: var(--text-nav-hover)') &&
      sidebarStyles.includes('--sb-text-strong: var(--text-nav-active)') &&
      /\.sb-item\s*\{[^}]*height:\s*var\(--control-height\);[^}]*font-size:\s*var\(--type-nav-size\);[^}]*font-weight:\s*var\(--type-nav-weight\);[^}]*color:\s*var\(--sb-text\);[^}]*line-height:\s*var\(--type-nav-line-height\);/s.test(sidebarStyles) &&
      /\.sb-item\.is-active,[\s\S]*?font-weight:\s*var\(--type-nav-active-weight\);/s.test(sidebarStyles) &&
      /\.sb-section-label\s*\{[^}]*height:\s*24px;[^}]*font-size:\s*var\(--type-chip-size\);[^}]*font-weight:\s*var\(--type-chip-weight\);[^}]*letter-spacing:\s*0;/s.test(sidebarStyles),
  ],
  [
    'persistent sidebar routes share one active icon semantic',
    (sidebarComponent.match(/activeIconStyle\('var\(--nav-active-icon\)'\)/g) ?? []).length === 4 &&
      !/activeIconStyle\('var\(--nav-icon-[^)]+\)'\)/.test(sidebarComponent),
  ],
  [
    'sidebar follows the current no-focus-highlight contract',
    /\.sb-item:focus-visible\s*\{\s*outline:\s*none !important;\s*\}/s.test(sidebarStyles) &&
      /(?:^|\n):focus-visible\s*\{\s*outline:\s*none !important;\s*\}/s.test(globalStyles) &&
      !/data-keyboard-(?:navigation|focus-rings)/.test(sidebarStyles),
  ],
  [
    'sidebar avatar uses the rounded-square shape',
    /\.sb-ws-avatar\s*\{[^}]*width:\s*28px;[^}]*height:\s*28px;[^}]*border-radius:\s*var\(--radius-8\);/s.test(sidebarStyles) &&
      sidebarComponent.includes('shape="rounded-square"') &&
      sidebarComponent.includes("label: '设置'") &&
      sidebarComponent.includes('navigate(\'/trade-trash\')') &&
      !sidebarComponent.includes('sb-utility'),
  ],
  ['control height', tokens.includes('--control-height: var(--control-height-sm)')],
  ['field height md', tokens.includes('--field-height-md: 32px')],
  [
    'desktop controls expose the canonical 28 32 36 height scale',
    tokens.includes('--control-height-sm: 28px') &&
      tokens.includes('--control-height-md: 32px') &&
      tokens.includes('--control-height-lg: 36px') &&
      !tokens.includes('--touch-target') &&
      !tokens.includes('(pointer: coarse)'),
  ],
  [
    'desktop typography uses bundled Inter with the approved desktop system CJK fallback',
    main.includes("@fontsource-variable/inter") &&
      !main.includes("@fontsource-variable/noto-sans-sc") &&
      !main.includes('@fontsource/geist-sans') &&
      tokens.includes('"Inter Variable"') &&
      tokens.includes('"SF Pro Display"') &&
      tokens.includes('-apple-system') &&
      tokens.includes('BlinkMacSystemFont') &&
      tokens.includes('"Segoe UI"') &&
      !/--font-ui-base:[\s\S]*?Noto Sans SC Variable[\s\S]*?;/.test(tokens),
  ],
  [
    'desktop icon constants match the 14 16 18 20 24 optical scale',
    ['ICON_SM = 14', 'ICON_MD = 16', 'ICON_LG = 18', 'ICON_XL = 20', 'ICON_2XL = 24']
      .every((contract) => iconSize.includes(contract)) && !iconSize.includes('ICON_XS = 12'),
  ],
  [
    'all desktop styles use semantic colors, type roles and explicit transitions',
    styleViolations.length === 0,
  ],
  [
    'every consumed custom property has a source definition',
    undefinedCustomProperties.length === 0,
  ],
  [
    'design tokens do not directly reference themselves',
    selfReferentialCustomProperties.length === 0,
  ],
  [
    'portaled UI keeps the calibrated application font',
    tokens.includes('--font-ui: var(--font-ui-base)') &&
      /\.hover-preview-pop\s*\{[^}]*--font-ui:\s*var\(--font-ui-base\);[^}]*font-family:\s*var\(--font-ui\);/s.test(
        read('src/components/HoverPreview.css'),
      ),
  ],
  ['trade row height', tokens.includes('--trade-row-height: 44px')],
  [
    'default trade route uses canonical list',
    (tradesPage !== null && tradesPage.includes('<ListView')) || (
      app.includes("import { TradesPage } from './views/TradesPage'") &&
      tradesPageModule.includes('<ListView')
    ),
  ],
  [
    'native form controls inherit the UI font',
    /:where\(\s*input:not\(\[type\]\)[^}]+\)\s*\{[^}]*font-family:\s*inherit;/s.test(globalStyles),
  ],
  [
    'native buttons inherit the UI font size',
    /button\s*\{[^}]*font-size:\s*inherit;/s.test(globalStyles),
  ],
  [
    'empty state motion uses the shared duration token',
    emptyStateStyles.includes('animation: fadeIn var(--dur-slow) var(--ease-out) both'),
  ],
  [
    'interactive transitions avoid transition all',
    !editorStyles.includes('transition: all') &&
      !strategyModalStyles.includes('transition: all') &&
      !statusIconStyles.includes('transition: all'),
  ],
  [
    'trade status animation has a single owner',
    !statusIconComponent.includes('animate={true}'),
  ],
  [
    'reduced motion globally suppresses non-essential animation',
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration:\s*0\.001ms !important;[\s\S]*transition-duration:\s*0\.001ms !important;/s.test(globalStyles),
  ],
  [
    'disabled primary actions use a quiet semantic state',
    /\.ui-btn-primary:disabled,[^{]*\{[^}]*color:\s*var\(--action-primary-disabled-text\);[^}]*background:\s*var\(--action-primary-disabled-bg\);[^}]*opacity:\s*1;/.test(buttonStyles),
  ],
  [
    'disabled danger-solid actions use their dedicated readable semantic state',
    ['--danger-solid-disabled-bg', '--danger-solid-disabled-border', '--danger-solid-disabled-text']
      .every((token) => tokens.includes(token)) &&
      /\.ui-btn-danger-solid:disabled,[\s\S]*?color:\s*var\(--danger-solid-disabled-text\);[\s\S]*?background:\s*var\(--danger-solid-disabled-bg\);[\s\S]*?border-color:\s*var\(--danger-solid-disabled-border\);[\s\S]*?opacity:\s*1;/s.test(buttonStyles),
  ],
  [
    'quick views keep resting tabs quiet and use shared hover and selection surfaces',
    /\.quick-view-chip,\s*\.quick-view-overflow\s*\{[^}]*background: transparent;/.test(quickViewStyles) &&
    ['--surface-control-hover', '--surface-control-active']
      .every((token) => tokens.includes(token) && quickViewStyles.includes(`var(${token})`)) &&
      !/(?:\blch\(|#[\da-f]{3,8}\b|inset 0 1px)/i.test(quickViewStyles),
  ],
  [
    'shared overlays consume semantic motion durations',
    modalShellStyles.includes('var(--motion-dialog-in)') &&
      commandPaletteStyles.includes('var(--motion-dialog-in)') &&
      globalStyles.includes('uiDialogExit var(--motion-dialog-out)') &&
      read('src/components/CommandPalette.tsx').includes('useExitClone') &&
      menuStyles.includes('var(--motion-menu)') &&
      !/(?:animation|transition)[^;]*(?:\d+ms|\d*\.\d+s)/.test(`${modalShellStyles}\n${commandPaletteStyles}\n${menuStyles}`),
  ],
  [
    'active breadcrumbs consume the canonical toolbar title typography',
    /\.crumbs-label\.is-active\s*\{[^}]*font-size:\s*var\(--type-toolbar-title-size\);[^}]*font-weight:\s*var\(--type-toolbar-title-weight\);[^}]*line-height:\s*var\(--type-toolbar-title-line-height\);/s.test(crumbsStyles) &&
      /--type-toolbar-title-weight:\s*var\(--font-weight-semibold\);/.test(tokens),
  ],
  [
    'meaningful metadata stays above the disabled contrast tier',
    /\.ui-toolbar-context\s*\{[^}]*color:\s*var\(--text-tertiary\)/s.test(toolbarStyles) &&
      /\.crumbs-context\s*\{[^}]*color:\s*var\(--text-tertiary\)/s.test(crumbsStyles) &&
      /\.tag-section-empty\s*\{[^}]*color:\s*var\(--text-tertiary\)/s.test(tagPresetStyles),
  ],
  [
    'sidebar workspace menu keeps a 24px pointer target',
    /\.sb-workspace-menu\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/s.test(sidebarWorkspaceStyles),
  ],
  [
    'trade chips use the canonical chip typography',
    /\.trade-row-tag,[\s\S]*?font-family:\s*var\(--font-ui\);[\s\S]*?font-size:\s*var\(--type-chip-size\);[\s\S]*?font-weight:\s*var\(--type-chip-weight\);[\s\S]*?font-feature-settings:\s*normal;[\s\S]*?line-height:\s*var\(--type-chip-line-height\);/s.test(
      tradeListStyles,
    ),
  ],
  [
    'filters and actions use their canonical semantic typography roles',
    /\.ui-filter-trigger,\s*\n\.ui-filter-chip\s*\{[^}]*font-family:\s*var\(--font-ui\);/s.test(filterBarStyles) &&
      /\.ui-filter-trigger\s*\{[^}]*font-size:\s*var\(--type-metadata-size\);[^}]*font-weight:\s*var\(--type-metadata-weight\);[^}]*line-height:\s*var\(--type-metadata-line-height\);/s.test(filterBarStyles) &&
      /\.ui-filter-chip\s*\{[^}]*font-size:\s*var\(--type-chip-size\);[^}]*font-weight:\s*var\(--type-chip-weight\);[^}]*line-height:\s*var\(--type-chip-line-height\);/s.test(filterBarStyles) &&
      /\.quick-view-chip,\s*\n\.quick-view-overflow\s*\{[^}]*font-family:\s*var\(--font-ui\);[^}]*font-size:\s*var\(--type-row-size\);[^}]*font-weight:\s*var\(--type-list-secondary-weight\);[^}]*line-height:\s*var\(--type-row-line-height\);/s.test(
        quickViewStyles,
      ) &&
      /\.tb-btn\s*\{[^}]*font-family:\s*var\(--font-ui\);[^}]*font-size:\s*var\(--type-row-size\);[^}]*font-weight:\s*var\(--font-weight-normal\);[^}]*line-height:\s*var\(--type-row-line-height\);/s.test(
        topbarStyles,
      ) &&
      /\.ui-btn,[\s\S]*?font-family:\s*var\(--font-ui\);[\s\S]*?font-size:\s*var\(--type-row-size\);[\s\S]*?font-weight:\s*var\(--type-row-weight\);[\s\S]*?line-height:\s*var\(--type-row-line-height\);/s.test(
        buttonStyles,
      ),
  ],
  [
    'trade group counts keep canonical numeric metrics',
    /\.trade-list-group-count\s*\{[^}]*color:\s*var\(--list-group-count\);[^}]*font-family:\s*var\(--font-ui\);[^}]*font-size:\s*var\(--type-metadata-size\);[^}]*font-weight:\s*var\(--font-weight-normal\);[^}]*font-feature-settings:\s*normal;[^}]*font-variant-numeric:\s*var\(--numeric-tabular\);[^}]*line-height:\s*var\(--type-metadata-line-height\);/s.test(
      tradeListStyles,
    ),
  ],
  [
    'trade dates, periods and board metadata consume their respective text roles',
    /\.trade-row-date\s*\{[^}]*color:\s*var\(--text-content-strong\);/s.test(tradeListStyles) &&
      /\.trade-row-timeframe\s*\{[^}]*color:\s*var\(--text-content-metadata\);/s.test(tradeListStyles) &&
      /\.bd-col-count\s*\{[^}]*color:\s*var\(--text-content-metadata\);/s.test(boardViewStyles) &&
      /\.bd-card-ref\s*\{[^}]*color:\s*var\(--text-content-metadata\);/s.test(boardViewStyles),
  ],
  [
    'risk scope choices inherit readable shared segmented typography',
    riskManagementComponent.includes('options={RISK_SCOPE_OPTIONS}') &&
      /\.ui-segmented-option\s*\{[^}]*color:\s*var\(--text-secondary\);[^}]*font-size:\s*var\(--type-metadata-size\);[^}]*font-weight:\s*var\(--type-metadata-weight\);[^}]*line-height:\s*var\(--type-metadata-line-height\);/s.test(segmentedStyles),
  ],
  [
    'virtual trade rows preserve native text rasterization',
    /top:\s*isSticky\s*\?\s*0\s*:\s*virtualRow\.start/.test(
      tradeListComponent,
    ) &&
      !tradeListComponent.includes('translateY(${virtualRow.start}px)'),
  ],

  // ── settings 页设计 token 契约（2026-07-24 审计修复后新增）──
  [
    'settings section title uses type-section-title tokens',
    /\.settings-section-title\s*\{[^}]*font-size:\s*var\(--type-section-title-size\);[^}]*font-weight:\s*var\(--type-section-title-weight\);/s.test(
      settingsLayoutStyles,
    ),
  ],
  [
    'dio section title also uses type-section-title tokens',
    /\.dio-section-title\s*\{[^}]*font-size:\s*var\(--type-section-title-size\);[^}]*font-weight:\s*var\(--type-section-title-weight\);/s.test(
      dioContentStyles,
    ),
  ],
  [
    'dio group title also uses type-section-title tokens',
    /\.dio-group-title\s*\{[^}]*font-size:\s*var\(--type-section-title-size\);[^}]*font-weight:\s*var\(--type-section-title-weight\);/s.test(
      dioContentStyles,
    ),
  ],
  [
    'updates section h2 uses type-section-title tokens',
    /\.update-section-head h2\s*\{[^}]*font-size:\s*var\(--type-section-title-size\);[^}]*font-weight:\s*var\(--type-section-title-weight\);/s.test(
      updatesPanelStyles,
    ),
  ],
  [
    'review pin setting h2 uses type-section-title tokens',
    /\.review-pin-setting h2\s*\{[^}]*font-size:\s*var\(--type-section-title-size\);[^}]*font-weight:\s*var\(--type-section-title-weight\);/s.test(
      reviewTemplatesStyles,
    ),
  ],
  [
    'settings nav item height uses field-height-md',
    /\.settings-nav-item\s*\{[^}]*height:\s*var\(--field-height-md\);/s.test(settingsLayoutStyles),
  ],
  [
    'DataSettingsPanel has no inline style props',
    !settingsDataPanel.includes('style={{'),
  ],
  [
    'data maintenance stays quiet until attention is required',
    settingsDataPanel.includes('if (pendingCount === 0) return null') &&
      settingsDataPanel.includes('最新备份尚未验证') === false &&
      !dataIOContent.includes('className="dio-safety-note"') &&
      /className="dio-btn"\s+disabled=\{dataBusy\}\s+onClick=\{electron \? onImportZip/.test(dataIOContent),
  ],
  [
    'Symbols settings renders the same asset mark as lists and editors',
    symbolsPanel.includes('<SymbolIcon symbol={active} preset={preset} size={ICON_XL}') &&
      symbolsPanel.includes('aria-pressed={activePresetId === preset.id}'),
  ],
  [
    'Tag chip remove uses radius-full (not bare 50%)',
    !tagPresetStyles.includes('border-radius: 50%') &&
      /\.settings-tag-chip-remove\s*\{[^}]*border-radius:\s*var\(--radius-full\);/s.test(tagPresetStyles),
  ],
  [
    'settings CSS uses --sp-* spacing tokens',
    /var\(--sp-/s.test(settingsLayoutStyles) ||
      /var\(--sp-/s.test(dioContentStyles) ||
      /var\(--sp-/s.test(updatesPanelStyles),
  ],

  // ── settings 深度 QA 契约（2026-07-24 第二轮修复后新增）──
  [
    'ShortcutsView.css has no dead .shortcuts-view class',
    !shortcutsViewCss.includes('.shortcuts-view {'),
  ],
  [
    'ShortcutsView.css has no dead .shortcuts-toolbar class',
    !shortcutsViewCss.includes('.shortcuts-toolbar {'),
  ],
  [
    'ShortcutsView.css has no dead .shortcuts-back class',
    !shortcutsViewCss.includes('.shortcuts-back {'),
  ],
  [
    'StrategiesView.css has no dead .st-title class',
    !strategiesViewCss.includes('.st-title {'),
  ],
  [
    'StrategiesView.css has no dead .st-foot class',
    !strategiesViewCss.includes('.st-foot {'),
  ],
  [
    'no --radius-12 or --radius-16 naming mismatch anywhere in src',
    !read('src/styles/tokens.css').includes('--radius-12') &&
      !read('src/styles/tokens.css').includes('--radius-16'),
  ],
  [
    'Button.css has no hardcoded white in color-mix',
    !buttonCss.includes('white 12%'),
  ],
  [
    'ProfileSettingsPanel.css has no hardcoded white in color-mix',
    !profileSettingsCss.includes('white 12%'),
  ],
  [
    'Display menus use the shared popover timing and easing',
    /uiPopIn\s+var\(--motion-menu\)\s+var\(--ease-out\)/.test(displayMenuCss),
  ],
  [
    'ShortcutsView.css animation uses var(--ease-in-out) token',
    shortcutsViewCss.includes('var(--ease-in-out)') &&
      !shortcutsViewCss.replace('var(--ease-in-out)', '').includes('ease-in-out'),
  ],
];

const failed = checks.filter(([, ok]) => !ok)

for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`)
}

if (failed.length > 0) {
  for (const violation of styleViolations) console.error(violation)
  process.exitCode = 1
} else {
  console.log('PASS: Trader Atlas design contract')
}
