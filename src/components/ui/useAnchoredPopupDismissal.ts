import { useLayoutEffect, useRef, type RefObject } from 'react'

const MINIMUM_VISIBLE_ANCHOR_RATIO = 0.95

/** Close a portaled popup when its trigger scrolls out of the modal body. */
export function useAnchoredPopupDismissal(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  popupRef: RefObject<HTMLElement | null>,
  dismiss: () => void,
) {
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!open || !anchor) return
    const modalBody = anchor.closest<HTMLElement>('.modal-shell-body')
    if (!modalBody) return

    anchor.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    let observing = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!observing || !entry || (entry.isIntersecting && entry.intersectionRatio >= MINIMUM_VISIBLE_ANCHOR_RATIO)) return
      observer.disconnect()
      const active = document.activeElement
      if (anchor.contains(active) || popupRef.current?.contains(active)) {
        modalBody.focus({ preventScroll: true })
      }
      dismissRef.current()
    }, { root: modalBody, threshold: MINIMUM_VISIBLE_ANCHOR_RATIO })
    observer.observe(anchor)
    return () => {
      observing = false
      observer.disconnect()
    }
  }, [open, anchorRef, popupRef])
}
