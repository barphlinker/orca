import { describe, expect, it, vi } from 'vitest'

const stored = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => stored.get(key) ?? null,
    setItem: async (key: string, value: string) => void stored.set(key, value)
  }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))

import { getCachedRelayBackgroundGraceMs, loadRelayBackgroundGraceMs } from './preferences'

describe('Orca Local default Relay background grace', () => {
  it('defaults to 5 minutes before and after storage load when unset', async () => {
    stored.clear()
    expect(getCachedRelayBackgroundGraceMs()).toBe(5 * 60_000)
    await expect(loadRelayBackgroundGraceMs()).resolves.toBe(5 * 60_000)
    expect(getCachedRelayBackgroundGraceMs()).toBe(5 * 60_000)
  })
})
