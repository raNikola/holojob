import { useEffect } from 'react'
import { createPortal } from 'react-dom'

/**
 * The one modal behaviour (owner brief 2026-12-10). It is rendered into `document.body`, so it is placed against the viewport whatever its parent does (a transformed
 * or clipped parent cannot move it): a backdrop over the whole screen, the panel 80 px (`top-20`) from the top edge and centred horizontally. A panel taller than the
 * viewport less that offset scrolls inside itself; the page behind does not scroll. Escape and a click on the backdrop call `onClose` unless `closeDisabled`.
 * `className` is the panel's look (width, border, padding, inner layout); `as` is its element (a `form` keeps its submit handler through the other props).
 */
export default function Modal({ labelledBy, onClose, closeDisabled = false, closeLabel = 'Close', as: Panel = 'div', className = '', children, ...panelProps }) {
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape' || closeDisabled) return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [onClose, closeDisabled])

  const dialog = (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
      <button type="button" className="absolute inset-0 bg-black/50" onClick={onClose} disabled={closeDisabled} aria-label={closeLabel} tabIndex={-1} />
      <Panel
        {...panelProps}
        className={`fixed left-1/2 top-20 w-[calc(100%-2rem)] max-h-[calc(100dvh-6rem)] -translate-x-1/2 overflow-y-auto ${className}`}
      >
        {children}
      </Panel>
    </div>
  )
  // Without a document (rendering to a string) there is nothing to portal into; the markup is the same.
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body)
}
