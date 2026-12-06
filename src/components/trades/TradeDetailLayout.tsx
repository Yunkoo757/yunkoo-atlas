import { createPortal } from 'react-dom'
import { isComposingKey } from '@/lib/keyboardComposition'
import { ModalPortalContext, useModalPortalRegistry, useModalShortcutScope } from '@/components/ui/ModalShell'
import { ICON_MD } from '@/icons/iconSize'
import { PanelToggleIcon } from '@/icons/StateIcons'
import { useCallback, useEffect, useLayoutEffect, useId, useRef, useState, type ReactNode } from 'react'
import { X } from '@/icons/appIcons'
import { Tooltip } from '@/components/ui/Tooltip'
import { useStore } from '@/store/useStore'
import { registerShortcutHandlers } from '@/shortcuts/engine'
import { useShortcutHint } from '@/shortcuts/useShortcutHint'
import './TradeDetailLayout.css'

const COMPACT_WINDOW = '(max-width: 1200px)'
const MINIMUM_INLINE_PROPERTIES_WIDTH = 920

export function TradeDetailLayout({
  recordLabel,
  header,
  toolbarHost,
  content,
  properties,
  revealProperties = false,
}: {
  recordLabel: string
  header: (propertiesToggle: ReactNode) => ReactNode
  toolbarHost?: HTMLElement | null
  content: ReactNode
  properties: ReactNode
  revealProperties?: boolean
}) {
  const [drawerOpen, setPropertiesOpen] = useState(false)
  const [temporaryReveal, setTemporaryReveal] = useState(revealProperties)
  const { portalRegistry, portalRootsRef } = useModalPortalRegistry()
  const [compact, setCompact] = useState(() => window.matchMedia(COMPACT_WINDOW).matches)
  const propertiesVisible = useStore((state) => state.display.detailPropertiesVisible !== false)
  const setDisplay = useStore((state) => state.setDisplay)
  const propertiesOpen = compact && (drawerOpen || temporaryReveal)
  useModalShortcutScope(propertiesOpen)
  const expanded = compact ? propertiesOpen : propertiesVisible || temporaryReveal
  const propertiesLabel = recordLabel + '属性'
  const closeLabel = '关闭' + propertiesLabel
  const propertiesHint = useShortcutHint(
    'trade.toggleProperties',
    expanded ? closeLabel : '打开' + propertiesLabel,
  )
  const propertiesId = useId()
  const layoutRef = useRef<HTMLDivElement>(null)
  const propertiesRef = useRef<HTMLElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const restoreFocusRef = useRef(false)

  useLayoutEffect(() => {
    if (propertiesRef.current) propertiesRef.current.inert = !expanded
  }, [expanded])

  const toggleProperties = useCallback(() => {
    setTemporaryReveal(false)
    if (compact) setPropertiesOpen(!expanded)
    else setDisplay({ detailPropertiesVisible: !expanded })
  }, [compact, expanded, setDisplay])

  useEffect(() => { setTemporaryReveal(revealProperties) }, [revealProperties])

  useEffect(() => registerShortcutHandlers({
    'trade.toggleProperties': toggleProperties,
  }), [toggleProperties])

  useLayoutEffect(() => {
    const layout = layoutRef.current
    if (!layout) return
    const media = window.matchMedia(COMPACT_WINDOW)
    const update = () => {
      setCompact(media.matches || layout.clientWidth < MINIMUM_INLINE_PROPERTIES_WIDTH)
    }
    const observer = new ResizeObserver(update)
    observer.observe(layout)
    media.addEventListener('change', update)
    update()
    return () => {
      observer.disconnect()
      media.removeEventListener('change', update)
    }
  }, [])
  useEffect(() => { setPropertiesOpen(false) }, [compact])

  useLayoutEffect(() => {
    if (!propertiesOpen) {
      if (restoreFocusRef.current) toggleRef.current?.focus({ preventScroll: true })
      restoreFocusRef.current = false
      return
    }
    const drawer = propertiesRef.current
    const layout = layoutRef.current
    if (!drawer || !layout) return

    const backgroundElements = [
      ...(toolbarHost ? [toolbarHost] : []),
      ...layout.querySelectorAll<HTMLElement>(':scope > :not(.dv-body), .dv-main'),
    ]
    const previousBackgroundState = backgroundElements.map((element) => ({
      element,
      inert: element.inert,
      ariaHidden: element.getAttribute('aria-hidden'),
    }))
    for (const element of backgroundElements) {
      element.inert = true
      element.setAttribute('aria-hidden', 'true')
    }

    if (!portalRootsRef.current.size) closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || document.querySelector('[data-modal-shell-id]')) return
      if (event.key === 'Escape') {
        if (portalRootsRef.current.size) return
        const target = event.target
        if (
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          (target instanceof HTMLElement && target.isContentEditable)
        ) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        restoreFocusRef.current = true
        setTemporaryReveal(false)
        setPropertiesOpen(false)
        return
      }
      if (event.key !== 'Tab') return

      const roots = [drawer, ...portalRootsRef.current]
      const focusable = roots.flatMap(root => Array.from(root.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]',
      ))).filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0)
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) {
        event.preventDefault()
        drawer.focus()
        return
      }
      const active = document.activeElement
      if (!roots.some(root => root.contains(active)) || (event.shiftKey && active === first)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      for (const { element, inert, ariaHidden } of previousBackgroundState) {
        element.inert = inert
        if (ariaHidden == null) element.removeAttribute('aria-hidden')
        else element.setAttribute('aria-hidden', ariaHidden)
      }
    }
  }, [propertiesOpen, portalRootsRef, toolbarHost])

  const closeProperties = () => {
    restoreFocusRef.current = true
    setTemporaryReveal(false)
    setPropertiesOpen(false)
  }

  const propertiesToggle = (
        <button
          type="button"
          className="trade-detail-properties-toggle"
          ref={toggleRef}
          onClick={toggleProperties}
          aria-controls={propertiesId}
          aria-expanded={expanded}
          aria-label={propertiesHint.ariaLabel}
          {...(propertiesHint.hint ? { 'aria-keyshortcuts': propertiesHint.hint } : {})}
        >
          <PanelToggleIcon side="right" expanded={expanded} size={ICON_MD} />
          <span>属性</span>
        </button>
  )

  return (
    <div className={`trade-detail-layout${compact ? ' is-properties-compact' : expanded ? '' : ' is-properties-hidden'}`} ref={layoutRef}>
      {toolbarHost ? createPortal(header(propertiesToggle), toolbarHost) : header(propertiesToggle)}
      <div className="dv-body">
        <section className="dv-main" aria-label={recordLabel + '详情'}>{content}</section>
        {compact && (
          <button
            type="button"
            className="trade-detail-properties-backdrop"
            data-open={propertiesOpen}
            aria-hidden={!propertiesOpen}
            aria-label={closeLabel}
            tabIndex={-1}
            onClick={closeProperties}
          />
        )}
        <aside
          className={'dv-props' + (propertiesOpen ? ' is-properties-open' : '')}
          id={propertiesId}
          ref={propertiesRef}
          aria-hidden={!expanded}
          aria-label={propertiesLabel}
          role={propertiesOpen ? 'dialog' : undefined}
          aria-modal={propertiesOpen ? 'true' : undefined}
          tabIndex={-1}
        >
          <Tooltip asChild content={closeLabel} label={closeLabel}>
            <button
              type="button"
              className="trade-detail-properties-close"
              ref={closeRef}
              onClick={closeProperties}
              aria-label={closeLabel}
            >
              <X size={ICON_MD} />
            </button>
          </Tooltip>
          <ModalPortalContext.Provider value={portalRegistry}>{properties}</ModalPortalContext.Provider>
        </aside>
      </div>
    </div>
  )
}
