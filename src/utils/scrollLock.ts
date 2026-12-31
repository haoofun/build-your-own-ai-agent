interface PageScrollLock {
  count: number
  scrollX: number
  scrollY: number
  bodyCssText: string
  rootScrollBehavior: string
}

let activeLock: PageScrollLock | null = null

/**
 * Freeze the document without moving its visual position, then restore the
 * exact coordinates when the last overlay releases its lock.
 */
export function lockPageScroll(): () => void {
  if (activeLock) {
    activeLock.count += 1
  } else {
    activeLock = {
      count: 1,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      bodyCssText: document.body.style.cssText,
      rootScrollBehavior: document.documentElement.style.scrollBehavior,
    }

    document.body.classList.add('overlay-open')
    document.body.style.position = 'fixed'
    document.body.style.top = `${-activeLock.scrollY}px`
    document.body.style.left = `${-activeLock.scrollX}px`
    document.body.style.width = '100%'
    document.body.style.overflow = 'hidden'
  }

  let released = false
  return () => {
    if (released || !activeLock) return
    released = true
    activeLock.count -= 1
    if (activeLock.count > 0) return

    const lock = activeLock
    activeLock = null
    document.body.classList.remove('overlay-open')
    document.body.style.cssText = lock.bodyCssText
    document.documentElement.style.scrollBehavior = 'auto'
    window.scrollTo(lock.scrollX, lock.scrollY)
    document.documentElement.style.scrollBehavior = lock.rootScrollBehavior
  }
}
