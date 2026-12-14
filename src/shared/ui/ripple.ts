const RIPPLE_TARGET_SELECTOR = [
  'a[href]',
  'a.back-link',
  'button',
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '.n-button',
  '.problem-card',
  '.select-row',
  'summary',
].join(', ')

const EXCLUDED_CONTAINER_SELECTOR =
  '[data-no-ripple], .sidebar-overlay, .cm-editor, .monaco-editor, .md-editor'

const LAYER_ID = 'app-ripple-layer'

function prefersReducedMotion(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
}

function isDisabledControl(element: HTMLElement): boolean {
  if ('disabled' in element && (element as HTMLButtonElement).disabled)
    return true
  if (element.getAttribute('aria-disabled') === 'true') return true
  if (element.classList.contains('n-button--disabled')) return true
  return false
}

function resolveRippleTarget(eventTarget: EventTarget | null): HTMLElement | null {
  if (!(eventTarget instanceof Element)) return null
  if (eventTarget.closest(EXCLUDED_CONTAINER_SELECTOR)) return null
  if (
    eventTarget instanceof HTMLInputElement &&
    !['button', 'submit', 'reset'].includes(eventTarget.type)
  )
    return null
  if (
    eventTarget instanceof HTMLTextAreaElement ||
    eventTarget instanceof HTMLSelectElement ||
    eventTarget instanceof HTMLOptionElement
  )
    return null

  const candidate = eventTarget.closest<HTMLElement>(RIPPLE_TARGET_SELECTOR)
  if (!candidate) return null
  if (candidate.closest(EXCLUDED_CONTAINER_SELECTOR)) return null
  if (isDisabledControl(candidate)) return null
  return candidate
}

function ensureRippleLayer(): HTMLElement {
  const existing = document.getElementById(LAYER_ID)
  if (existing) return existing
  const layer = document.createElement('div')
  layer.id = LAYER_ID
  layer.className = 'app-ripple-layer'
  layer.setAttribute('aria-hidden', 'true')
  document.body.append(layer)
  return layer
}

function spawnRipple(target: HTMLElement, clientX: number, clientY: number) {
  const rect = target.getBoundingClientRect()
  if (rect.width < 1 || rect.height < 1) return

  const style = window.getComputedStyle(target)
  const isCompactInline =
    style.display === 'inline' ||
    (target.tagName === 'A' &&
      rect.height < 28 &&
      style.backgroundColor === 'rgba(0, 0, 0, 0)')

  const padX = isCompactInline ? 6 : 0
  const padY = isCompactInline ? 4 : 0
  const left = rect.left - padX
  const top = rect.top - padY
  const width = rect.width + padX * 2
  const height = rect.height + padY * 2

  const clip = document.createElement('span')
  clip.className = 'app-ripple-clip'
  clip.style.left = `${left}px`
  clip.style.top = `${top}px`
  clip.style.width = `${width}px`
  clip.style.height = `${height}px`
  clip.style.borderRadius = isCompactInline
    ? '6px'
    : style.borderRadius || '4px'

  const originX = Number.isFinite(clientX)
    ? Math.min(Math.max(clientX - left, 0), width)
    : width / 2
  const originY = Number.isFinite(clientY)
    ? Math.min(Math.max(clientY - top, 0), height)
    : height / 2

  const maxX = Math.max(originX, width - originX)
  const maxY = Math.max(originY, height - originY)
  const diameter = Math.min(Math.hypot(maxX, maxY) * 2 + 4, 1400)

  const wave = document.createElement('span')
  wave.className = 'app-ripple-wave'
  wave.style.width = `${diameter}px`
  wave.style.height = `${diameter}px`
  wave.style.left = `${originX - diameter / 2}px`
  wave.style.top = `${originY - diameter / 2}px`
  wave.style.color = style.color || 'currentColor'

  clip.append(wave)
  ensureRippleLayer().append(clip)

  let removed = false
  const cleanup = () => {
    if (removed) return
    removed = true
    clip.remove()
  }
  wave.addEventListener('animationend', cleanup, { once: true })
  window.setTimeout(cleanup, 560)
}

export function installClickRipple(): () => void {
  if (typeof document === 'undefined') return () => undefined

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (prefersReducedMotion()) return
    const target = resolveRippleTarget(event.target)
    if (!target) return
    spawnRipple(target, event.clientX, event.clientY)
  }

  document.addEventListener('pointerdown', onPointerDown, {
    capture: true,
    passive: true,
  })

  return () => {
    document.removeEventListener('pointerdown', onPointerDown, {
      capture: true,
    })
    document.getElementById(LAYER_ID)?.remove()
  }
}
