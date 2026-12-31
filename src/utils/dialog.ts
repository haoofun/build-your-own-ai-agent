interface DialogKeyEvent {
  key: string
  shiftKey: boolean
  defaultPrevented: boolean
  preventDefault: () => void
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[contenteditable="true"]',
  '[tabindex]',
].join(',')

/** Keep Tab navigation inside a modal dialog, including native-dialog edge cases. */
export function containDialogFocus(dialog: HTMLElement, event: DialogKeyEvent) {
  if (event.key !== 'Tab' || event.defaultPrevented) return

  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0)

  if (!focusable.length) {
    event.preventDefault()
    dialog.focus({ preventScroll: true })
    return
  }

  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = document.activeElement
  const focusIsOutside = !active || !dialog.contains(active)

  if (event.shiftKey && (active === first || focusIsOutside)) {
    event.preventDefault()
    last.focus({ preventScroll: true })
  } else if (!event.shiftKey && (active === last || focusIsOutside)) {
    event.preventDefault()
    first.focus({ preventScroll: true })
  }
}
