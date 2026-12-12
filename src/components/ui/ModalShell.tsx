import { restoreFocusIfUnclaimed } from '@/lib/restoreFocus'
import { toastStore } from '@/lib/toast'
import { isComposingKey } from '@/lib/keyboardComposition'
import { ICON_MD } from '@/icons/iconSize'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { X } from '@/icons/appIcons'
import { useExitClone } from '@/components/ui/useExitClone'
import { useShortcutStore } from '@/store/shortcutStore'
import './ModalShell.css'

export function useModalShortcutScope(open = true) {
  useEffect(() => {
    if (!open) return
    const { acquireModalOverlay, releaseModalOverlay } = useShortcutStore.getState()
    acquireModalOverlay()
    return releaseModalOverlay
  }, [open])
}

let openShells = 0
let previousBodyOverflow = ''

function focusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(
    'button, a[href], input, select, textarea, summary, [contenteditable="true"], [tabindex]',
  )).filter(element =>
    (element.tabIndex >= 0 || (!element.hasAttribute('tabindex') && element.isContentEditable)) &&
    !element.matches(':disabled') && !element.closest('[inert]') &&
    element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible',
  )
}

type ModalPortalRegistry = {
  registerPortalRoot: (root: HTMLElement) => () => void
}

export const ModalPortalContext = createContext<ModalPortalRegistry | null>(null)

/**
 * 将挂到 document.body 的菜单、选择器或日期层登记为当前 Modal 的焦点域。
 * 没有 Modal 上下文时保持无操作，基础浮层仍可独立使用。
 */
export function useModalPortalRoot(): (root: HTMLElement | null) => void {
  const registry = useContext(ModalPortalContext)
  const unregisterRef = useRef<(() => void) | null>(null)

  useEffect(() => () => unregisterRef.current?.(), [])

  return useCallback((root: HTMLElement | null) => {
    unregisterRef.current?.()
    unregisterRef.current = root && registry ? registry.registerPortalRoot(root) : null
  }, [registry])
}

export function useModalPortalRegistry(busy = false) {
  const portalRootsRef = useRef(new Set<HTMLElement>())
  const portalRegistry = useMemo(() => ({
    registerPortalRoot(root: HTMLElement) {
      portalRootsRef.current.add(root)
      if (busy) root.setAttribute('inert', '')
      return () => {
        root.removeAttribute('inert')
        portalRootsRef.current.delete(root)
      }
    },
  }), [busy])
  return { portalRootsRef, portalRegistry }
}

export function ModalShell({
  id,
  title,
  description,
  children,
  footer,
  busy = false,
  dismissible = true,
  size = 'default',
  panelClassName,
  bodyClassName,
  footerClassName,
  initialFocusSelector,
  returnFocusTo,
  describedById,
  onDropFiles,
  onClose,
}: {
  id?: string
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  busy?: boolean
  dismissible?: boolean
  size?: 'default' | 'compact' | 'wide'
  panelClassName?: string
  bodyClassName?: string
  footerClassName?: string
  initialFocusSelector?: string
  returnFocusTo?: HTMLElement | null
  describedById?: string
  onDropFiles?: (files: File[]) => void
  onClose: () => void
}) {
  const modalId = useId()
  const titleId = useId()
  const descriptionId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const toastRegionRef = useRef<HTMLDivElement>(null)
  const [fileDragging, setFileDragging] = useState(false)
  const focusOptions = useRef({ initialFocusSelector, returnFocusTo })
  focusOptions.current = { initialFocusSelector, returnFocusTo }
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const exitRef = useExitClone<HTMLDivElement>()
  const { portalRootsRef, portalRegistry } = useModalPortalRegistry(busy)
  useModalShortcutScope()

  useLayoutEffect(() => {
    const region = toastRegionRef.current
    if (region) return toastStore.registerDialog(region)
  }, [])

  const isTopmostModal = useCallback(
    () => {
      const overlays = document.querySelectorAll<HTMLElement>('[data-modal-shell-id]')
      return overlays[overlays.length - 1]?.dataset.modalShellId === modalId
    },
    [modalId],
  )

  useEffect(() => {
    returnFocusRef.current = focusOptions.current.returnFocusTo ?? (
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    )
    if (openShells === 0) previousBodyOverflow = document.body.style.overflow
    openShells += 1
    document.body.style.overflow = 'hidden'
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current
      if (!panel || !isTopmostModal()) return
      const { initialFocusSelector } = focusOptions.current
      const preferred = initialFocusSelector
        ? panel.querySelector<HTMLElement>(initialFocusSelector)
        : panel.querySelector<HTMLElement>('[data-autofocus]')
      preferred?.focus()
      if (preferred && document.activeElement === preferred) return
      const controls = focusableElements(panel)
      const field = controls.find(element => element.matches(
        '.modal-shell-body :is(input:not([type]), input[type="text"], input[type="search"], input[type="number"], textarea):not([readonly])',
      ))
      const cancel = controls.find(element => element.matches('.modal-shell-footer button') && element.textContent?.trim() === '取消')
      const initial = field ?? cancel ?? controls.find(element => element.matches('.modal-shell-close')) ?? panel
      initial.focus()
    })
    return () => {
      cancelAnimationFrame(frame)
      openShells -= 1
      if (openShells === 0) document.body.style.overflow = previousBodyOverflow
      const target = returnFocusRef.current
      requestAnimationFrame(() => {
        restoreFocusIfUnclaimed(target)
      })
    }
  }, [isTopmostModal])

  useEffect(() => {
    for (const root of portalRootsRef.current) {
      if (busy) root.setAttribute('inert', '')
      else root.removeAttribute('inert')
    }
  }, [busy])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const panel = panelRef.current
      if (!panel || !isTopmostModal() || isComposingKey(event)) return
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        if (!busy && dismissible) onClose()
        return
      }
      if (event.key !== 'Tab') return
      if (event.defaultPrevented) return
      const focusable = [
        ...focusableElements(panel),
        ...Array.from(portalRootsRef.current).flatMap(focusableElements),
      ]
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) {
        event.preventDefault()
        panel.focus()
        return
      }
      const activeElement = document.activeElement
      const activeInsideModal = panel.contains(activeElement) ||
        Array.from(portalRootsRef.current).some((root) => root.contains(activeElement))
      if (!activeInsideModal) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
        return
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, dismissible, isTopmostModal, onClose])

  return createPortal(
    <ModalPortalContext.Provider value={portalRegistry}>
      <div
        ref={exitRef}
        className="modal-shell-overlay"
        data-modal-shell-id={modalId}
        role="presentation"
        onDragOver={onDropFiles && (event => {
          if (!event.dataTransfer.types.includes('Files') || !isTopmostModal()) return
          event.preventDefault()
          event.stopPropagation()
          const acceptsFiles = !busy && event.target instanceof Node && panelRef.current?.contains(event.target)
          event.dataTransfer.dropEffect = acceptsFiles ? 'copy' : 'none'
          setFileDragging(Boolean(acceptsFiles))
        })}
        onDragLeave={onDropFiles && (event => {
          const next = event.relatedTarget
          if (!(next instanceof Node) || !panelRef.current?.contains(next)) setFileDragging(false)
        })}
        onDrop={onDropFiles && (event => {
          if (!event.dataTransfer.types.includes('Files') || !isTopmostModal()) return
          event.preventDefault()
          event.stopPropagation()
          setFileDragging(false)
          if (busy || !(event.target instanceof Node) || !panelRef.current?.contains(event.target)) return
          const files = Array.from(event.dataTransfer.files)
          if (files.length) onDropFiles(files)
        })}
        onMouseDown={(event) => {
          if (
            isTopmostModal() &&
            !busy &&
            dismissible &&
            event.target === event.currentTarget
          ) onClose()
        }}
      >
        <div
          id={id}
          ref={panelRef}
          className={[
            'modal-shell',
            size === 'compact' ? 'is-compact' : '',
            size === 'wide' ? 'is-wide' : '',
            panelClassName ?? '',
          ].filter(Boolean).join(' ')}
          onKeyDownCapture={event => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
            if (event.defaultPrevented || isComposingKey(event.nativeEvent) || !isTopmostModal() || portalRootsRef.current.size) return
            const save = event.currentTarget.querySelector<HTMLButtonElement>('button[data-dialog-save]')
            event.preventDefault()
            event.stopPropagation()
            if (save && !event.repeat && !busy && !save.disabled) save.click()
          }}
          role="dialog"
          data-file-drag={fileDragging && !busy ? 'true' : undefined}
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={[
            description ? descriptionId : null,
            describedById ?? null,
          ].filter(Boolean).join(' ') || undefined}
          aria-busy={busy || undefined}
          tabIndex={-1}
        >
          <header className="modal-shell-header">
            <div className="modal-shell-heading">
              <h2 id={titleId}>{title}</h2>
              {description ? <p id={descriptionId}>{description}</p> : null}
            </div>
            {dismissible ? (
              <button
                type="button"
                className="modal-shell-close"
                aria-label="关闭"
                disabled={busy}
                onClick={onClose}
              >
              <X size={ICON_MD} aria-hidden />
              </button>
            ) : null}
          </header>
          {children ? (
            <div className={['modal-shell-body', bodyClassName ?? ''].filter(Boolean).join(' ')} tabIndex={-1}>
              {children}
            </div>
          ) : null}
          <div ref={toastRegionRef} className="modal-shell-notifications" />
          {footer ? (
            <footer className={['modal-shell-footer', footerClassName ?? ''].filter(Boolean).join(' ')}>
              {footer}
            </footer>
          ) : null}
        </div>
      </div>
    </ModalPortalContext.Provider>,
    document.body,
  )
}
