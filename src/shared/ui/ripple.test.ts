import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installClickRipple } from './ripple'

class FakeElement {
  id = ''
  tagName: string
  className = ''
  disabled = false
  type = ''
  style: Record<string, string> = {}
  attrs = new Map<string, string>()
  children: FakeElement[] = []
  parent: FakeElement | null = null
  listeners = new Map<string, Array<(event: Event) => void>>()
  rect = { left: 10, top: 10, width: 80, height: 24 }

  constructor(tagName = 'DIV') {
    this.tagName = tagName.toUpperCase()
  }

  get classList() {
    return {
      contains: (name: string) => this.className.split(/\s+/).includes(name),
    }
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, value)
  }

  getAttribute(name: string) {
    return this.attrs.get(name) ?? null
  }

  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.parent = this
      this.children.push(node)
    }
  }

  remove() {
    if (!this.parent) return
    this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = null
  }

  addEventListener(name: string, listener: (event: Event) => void) {
    const list = this.listeners.get(name) ?? []
    list.push(listener)
    this.listeners.set(name, list)
  }

  dispatchEvent(event: Event) {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event)
    return true
  }

  getBoundingClientRect() {
    return this.rect as DOMRect
  }

  matches(selector: string): boolean {
    const parts = selector.split(',').map((item) => item.trim())
    return parts.some((part) => {
      if (part === 'a[href]') return this.tagName === 'A' && this.attrs.has('href')
      if (part === 'a.back-link')
        return this.tagName === 'A' && this.classList.contains('back-link')
      if (part === 'button') return this.tagName === 'BUTTON'
      if (part === '[data-no-ripple]') return this.attrs.has('data-no-ripple')
      if (part === '.sidebar-overlay')
        return this.classList.contains('sidebar-overlay')
      if (part.startsWith('.')) return this.classList.contains(part.slice(1))
      return false
    })
  }

  closest(selector: string): FakeElement | null {
    let cursor: FakeElement | null = this
    while (cursor) {
      if (cursor.matches(selector)) return cursor
      cursor = cursor.parent
    }
    return null
  }
}

class FakeInput extends FakeElement {
  constructor() {
    super('INPUT')
    this.type = 'text'
  }
}

describe('installClickRipple', () => {
  let docListeners: Map<string, Array<(event: unknown) => void>>
  let body: FakeElement
  let reducedMotion = false
  let cleanup: () => void

  beforeEach(() => {
    reducedMotion = false
    docListeners = new Map()
    body = new FakeElement('BODY')

    vi.stubGlobal('Element', FakeElement)
    vi.stubGlobal('HTMLInputElement', FakeInput)
    vi.stubGlobal('HTMLTextAreaElement', class extends FakeElement {})
    vi.stubGlobal('HTMLSelectElement', class extends FakeElement {})
    vi.stubGlobal('HTMLOptionElement', class extends FakeElement {})
    vi.stubGlobal('document', {
      body,
      createElement: (tag: string) => new FakeElement(tag),
      getElementById: (id: string) =>
        body.children.find((child) => child.id === id) ?? null,
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        const list = docListeners.get(name) ?? []
        list.push(fn)
        docListeners.set(name, list)
      },
      removeEventListener: (name: string, fn: (event: unknown) => void) => {
        const list = (docListeners.get(name) ?? []).filter((item) => item !== fn)
        docListeners.set(name, list)
      },
    })
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: reducedMotion }),
      getComputedStyle: () => ({
        display: 'inline',
        backgroundColor: 'rgba(0, 0, 0, 0)',
        borderRadius: '4px',
        color: 'rgb(37, 99, 235)',
      }),
      setTimeout: globalThis.setTimeout,
    })

    cleanup = installClickRipple()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  function firePointerDown(target: FakeElement, button = 0) {
    const handlers = docListeners.get('pointerdown') ?? []
    for (const handler of handlers) {
      handler({
        target,
        pointerType: 'mouse',
        button,
        clientX: 25,
        clientY: 16,
      })
    }
  }

  it('spawns a clipped ripple in the detached layer without mutating target overflow', () => {
    const link = new FakeElement('A')
    link.setAttribute('href', '/problems')
    link.className = 'back-link'
    link.style.overflow = 'visible'

    firePointerDown(link)

    expect(link.style.overflow).toBe('visible')
    const layer = body.children.find((child) => child.id === 'app-ripple-layer')
    expect(layer).toBeDefined()
    expect(layer!.children).toHaveLength(1)
    const clip = layer!.children[0]!
    expect(clip.className).toBe('app-ripple-clip')
    expect(clip.children).toHaveLength(1)
    expect(clip.children[0]!.className).toBe('app-ripple-wave')

    clip.children[0]!.dispatchEvent(new Event('animationend'))
    expect(layer!.children).toHaveLength(0)
  })

  it('ignores disabled buttons, sidebar overlay, text inputs, non-primary clicks, and reduced-motion', () => {
    const disabled = new FakeElement('BUTTON')
    disabled.disabled = true
    const overlay = new FakeElement('BUTTON')
    overlay.className = 'sidebar-overlay'
    const input = new FakeInput()
    const normal = new FakeElement('BUTTON')

    firePointerDown(disabled)
    firePointerDown(overlay)
    firePointerDown(input)
    firePointerDown(normal, 2)
    expect(body.children).toHaveLength(0)

    reducedMotion = true
    firePointerDown(normal, 0)
    expect(body.children).toHaveLength(0)
  })
})
