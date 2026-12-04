import { describe, expect, it } from 'vitest'
import { ThemeStore } from '../theme.js'

describe('ThemeStore', () => {
  it('starts from the handshake theme and applies a valid host/theme payload', () => {
    const store = new ThemeStore('dark')
    const seen: string[] = []
    store.on((theme) => seen.push(theme))

    expect(store.apply({ theme: 'light', locale: 'en-US' })).toBe(true)
    expect(store.theme).toBe('light')
    expect(store.locale).toBe('en-US')
    expect(seen).toEqual(['light'])
  })

  it('falls back to dark and ignores empty or non-string themes', () => {
    const store = new ThemeStore('')
    const seen: string[] = []
    store.on((theme) => seen.push(theme))

    expect(store.theme).toBe('dark')
    expect(store.apply(undefined)).toBe(false)
    expect(store.apply(null)).toBe(false)
    expect(store.apply({})).toBe(false)
    expect(store.apply({ theme: '' })).toBe(false)
    expect(store.apply({ theme: 42 })).toBe(false)
    expect(store.theme).toBe('dark')
    expect(seen).toEqual([])
  })

  it('applies valid theme tokens and drops malformed entries', () => {
    const store = new ThemeStore('dark')

    expect(
      store.apply({
        theme: 'light',
        tokens: {
          '--color-background-primary': ' #ffffff ',
          '--color-text-primary': '#202020',
          'font-sans': 'sans-serif',
          '--empty': '   ',
          '--number': 42,
          '--null': null,
        },
      }),
    ).toBe(true)
    expect(store.tokens).toEqual({
      '--color-background-primary': '#ffffff',
      '--color-text-primary': '#202020',
    })

    store.apply({ theme: 'dark', tokens: 'not-a-record' })
    expect(store.tokens).toEqual({})
  })

  it('keeps the previous tokens when a payload omits them', () => {
    const store = new ThemeStore('dark')
    store.apply({ theme: 'light', tokens: { '--color-text-primary': '#202020' } })

    store.apply({ theme: 'dark' })

    expect(store.theme).toBe('dark')
    expect(store.tokens).toEqual({ '--color-text-primary': '#202020' })
  })

  it('keeps notifying the remaining handlers when one of them throws', () => {
    const store = new ThemeStore('dark')
    const seen: string[] = []
    store.on(() => {
      throw new Error('broken listener')
    })
    store.on((theme) => seen.push(theme))

    store.apply({ theme: 'light' })

    expect(seen).toEqual(['light'])
  })

  it('stops delivering after unsubscribe and dispose', () => {
    const store = new ThemeStore('dark')
    const seen: string[] = []
    const off = store.on((theme) => seen.push(theme))

    off()
    store.apply({ theme: 'light' })
    expect(seen).toEqual([])

    store.on((theme) => seen.push(theme))
    store.dispose()
    store.apply({ theme: 'dark' })
    expect(seen).toEqual([])
  })

  it('rejects a non-function handler', () => {
    const store = new ThemeStore()

    expect(() => store.on(undefined as unknown as (theme: string) => void)).toThrowError(TypeError)
  })
})
