import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthResponse } from '@/types/auth'

const AUTH_KEY = 'wishhub-auth'
const loginKey = (id: string) => `${AUTH_KEY}:login:${id}`
const tokenKey = (id: string) => `${AUTH_KEY}:tokens:${id}`
const auth = (id = 'A'): AuthResponse => ({
  user: { id, username: id, displayName: id }, accessToken: `access-${id}`, refreshToken: `refresh-${id}`, expiresAt: '2099-01-01',
})
const envelope = (id: string, sessionId: string) => ({ state: { ...auth(id), sessionId }, version: 0 })
const tokens = (id: string, sessionId: string, suffix = 'rotated') => ({
  sessionId, userId: id, accessToken: `access-${id}-${suffix}`, refreshToken: `refresh-${id}-${suffix}`,
})
let useAuthStore: typeof import('./auth').useAuthStore
let syncAuthFromStorage: typeof import('./auth').syncAuthFromStorage
let removeStorageListeners: () => void

function storageEvent(key: string | null, newValue: string | null = null, storageArea = localStorage) {
  window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea }))
}

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  const listenerSpy = vi.spyOn(window, 'addEventListener')
  removeStorageListeners = () => {
    for (const [type, listener] of listenerSpy.mock.calls) {
      if (type === 'storage') window.removeEventListener(type, listener as EventListener)
    }
  }
  ;({ useAuthStore, syncAuthFromStorage } = await import('./auth'))
})
afterEach(() => {
  removeStorageListeners()
  vi.restoreAllMocks()
})

describe('cross-tab auth storage', () => {
  it('keeps only the winning login credentials when two tabs sign in together', async () => {
    await useAuthStore.getState().setAuth(auth('original'))
    localStorage.setItem(loginKey('obsolete'), JSON.stringify(envelope('previous', 'obsolete')))
    localStorage.setItem(tokenKey('obsolete'), JSON.stringify(tokens('previous', 'obsolete')))
    vi.resetModules()
    const peer = (await import('./auth')).useAuthStore
    const write = Storage.prototype.setItem
    let competing: Promise<boolean> | undefined
    let peerStarted = false
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      write.call(this, key, value)
      if (!peerStarted && key.startsWith(`${AUTH_KEY}:login:`)) {
        peerStarted = true
        competing = peer.getState().setAuth(auth('peer'))
      }
    })
    expect(await useAuthStore.getState().setAuth(auth('first'))).toBe(true)
    expect(await competing).toBe(true)
    expect(syncAuthFromStorage()).toBe(true)
    expect(useAuthStore.getState().user?.id).toBe('peer')
    const surviving = loginKey(peer.getState().sessionId!)
    expect(Object.keys(localStorage).filter(key => key.startsWith(`${AUTH_KEY}:login:`))).toEqual([surviving])
    expect(localStorage.getItem(tokenKey('obsolete'))).toBeNull()
    await peer.getState().clearAuth()
    expect(localStorage.getItem(surviving)).toBe('expired')
    vi.resetModules()
    expect((await import('./auth')).useAuthStore.getState().user).toBeNull()
  })

  it('keeps a legacy logout after reload when storage is full', async () => {
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'legacy')))
    localStorage.setItem(tokenKey('legacy'), JSON.stringify(tokens('A', 'legacy')))
    expect(syncAuthFromStorage()).toBe(true)
    expect(useAuthStore.getState().user?.id).toBe('A')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })

    expect(await useAuthStore.getState().clearAuth()).toBe(true)
    expect(localStorage.getItem(AUTH_KEY)).toBeNull()
    expect(localStorage.getItem(tokenKey('legacy'))).toBeNull()
    vi.resetModules()
    expect((await import('./auth')).useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null })
  })

  it('accepts only one sign-in response for the same starting session', async () => {
    vi.resetModules()
    const peer = (await import('./auth')).useAuthStore
    const results = await Promise.all([
      useAuthStore.getState().setAuth(auth('first'), useAuthStore.getState().sessionVersion),
      peer.getState().setAuth(auth('second'), peer.getState().sessionVersion),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
    syncAuthFromStorage()
    const expected = results[0] ? 'first' : 'second'
    expect(useAuthStore.getState().user?.id).toBe(expected)
    expect(Object.keys(localStorage).filter(key => key.startsWith(`${AUTH_KEY}:login:`))).toHaveLength(1)
  })

  it('preserves a new login queued ahead of legacy logout', async () => {
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'legacy')))
    syncAuthFromStorage()
    vi.resetModules()
    const peer = (await import('./auth')).useAuthStore
    const signingIn = peer.getState().setAuth(auth('B'), peer.getState().sessionVersion)
    const signingOut = useAuthStore.getState().clearAuth()
    expect(await signingIn).toBe(true)
    expect(await signingOut).toBe(false)
    vi.resetModules()
    expect((await import('./auth')).useAuthStore.getState().user?.id).toBe('B')
  })

  it('persists legacy logout when IndexedDB is disabled', async () => {
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'legacy')))
    syncAuthFromStorage()
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError') })
    expect(await useAuthStore.getState().clearAuth()).toBe(true)
    vi.resetModules()
    expect((await import('./auth')).useAuthStore.getState().user).toBeNull()
  })

  it('clears the local login and keeps a warning when legacy logout cannot be persisted', async () => {
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'legacy')))
    syncAuthFromStorage()
    const before = useAuthStore.getState().sessionVersion
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    expect(await useAuthStore.getState().clearAuth()).toBe(true)
    expect(syncAuthFromStorage()).toBe(true)
    expect(useAuthStore.getState()).toMatchObject({
      user: null, accessToken: null, refreshToken: null, sessionId: null, sessionVersion: before + 1, logoutNotPersisted: true,
    })
    vi.restoreAllMocks()
    await useAuthStore.getState().setAuth(auth('B'))
    expect(useAuthStore.getState()).toMatchObject({ user: { id: 'B' }, logoutNotPersisted: false })
  })

  it.each([
    { version: 0, change: 'pointer removal', key: () => AUTH_KEY, value: () => null },
    { version: 0, change: 'login expiry', key: loginKey, value: () => 'expired' },
    { version: 1, change: 'login removal', key: loginKey, value: () => null },
    { version: 1, change: 'token expiry', key: tokenKey, value: (sessionId: string) => JSON.stringify({ sessionId, userId: 'A', expired: true }) },
  ])('clears a local-only logout warning after confirmed v$version $change', async ({ version, key, value }) => {
    if (version === 0) {
      localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'legacy')))
      syncAuthFromStorage()
    } else await useAuthStore.getState().setAuth(auth())
    const sessionId = useAuthStore.getState().sessionId!
    const denied = () => { throw new DOMException('Denied', 'SecurityError') }
    const open = vi.spyOn(indexedDB, 'open').mockImplementation(denied)
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied)
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(denied)
    expect(await useAuthStore.getState().clearAuth()).toBe(true)
    open.mockRestore()
    write.mockRestore()
    remove.mockRestore()

    const localLogout = useAuthStore.getState()
    expect(localLogout).toMatchObject({ user: null, accessToken: null, refreshToken: null, logoutNotPersisted: true })
    localStorage.setItem(tokenKey(sessionId), JSON.stringify(tokens('A', sessionId)))
    storageEvent(tokenKey(sessionId))
    expect(useAuthStore.getState()).toBe(localLogout)

    const changedKey = key(sessionId)
    const storedValue = value(sessionId)
    if (storedValue === null) localStorage.removeItem(changedKey)
    else localStorage.setItem(changedKey, storedValue)

    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied)
    storageEvent(changedKey)
    expect(useAuthStore.getState()).toBe(localLogout)
    read.mockRestore()
    storageEvent(changedKey)
    expect(useAuthStore.getState()).toMatchObject({
      user: null, accessToken: null, refreshToken: null, logoutNotPersisted: false, sessionVersion: localLogout.sessionVersion,
    })
  })

  it.each(['available', 'denied'])('preserves rotated legacy tokens during automatic expiry with IndexedDB %s', async (storage) => {
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'legacy')))
    syncAuthFromStorage()
    const initial = useAuthStore.getState()
    if (storage === 'denied') vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError') })
    const pending = initial.expireAuth(initial.sessionVersion, initial)
    const renewed = tokens('A', 'legacy')
    localStorage.setItem(tokenKey('legacy'), JSON.stringify(renewed))
    expect(await pending).toBe(false)
    expect(useAuthStore.getState()).toMatchObject({
      sessionId: 'legacy', accessToken: renewed.accessToken, refreshToken: renewed.refreshToken, sessionVersion: initial.sessionVersion,
    })
    vi.resetModules()
    expect((await import('./auth')).useAuthStore.getState().refreshToken).toBe(renewed.refreshToken)
  })

  it('completes an explicit legacy logout even if another tab rotates its tokens', async () => {
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'legacy')))
    syncAuthFromStorage()
    const pending = useAuthStore.getState().clearAuth()
    localStorage.setItem(tokenKey('legacy'), JSON.stringify(tokens('A', 'legacy')))
    expect(await pending).toBe(true)
    expect(localStorage.getItem(AUTH_KEY)).toBeNull()
    expect(localStorage.getItem(tokenKey('legacy'))).toBeNull()
    expect(useAuthStore.getState()).toMatchObject({ user: null, logoutNotPersisted: false })
  })

  it('persists a fresh session marker on every explicit login including the same account', async () => {
    await useAuthStore.getState().setAuth(auth())
    const first = useAuthStore.getState()
    await useAuthStore.getState().setAuth(auth())
    const second = useAuthStore.getState()
    expect(second.sessionId).toMatch(/^[a-f0-9]{32}$/)
    expect(second.sessionId).not.toBe(first.sessionId)
    expect(second.sessionVersion).toBe(first.sessionVersion + 1)
    expect(JSON.parse(localStorage.getItem(AUTH_KEY)!).state).toMatchObject({ sessionId: second.sessionId, user: { id: 'A' } })
  })

  it('hydrates only the token record belonging to the current persisted login', async () => {
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('B', 'session-B')))
    localStorage.setItem(tokenKey('session-A'), JSON.stringify(tokens('A', 'session-A')))
    localStorage.setItem(tokenKey('session-B'), JSON.stringify(tokens('B', 'session-B')))
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    vi.resetModules()
    const hydrated = (await import('./auth')).useAuthStore.getState()
    expect(hydrated).toMatchObject({ user: { id: 'B' }, sessionId: 'session-B', accessToken: 'access-B-rotated', refreshToken: 'refresh-B-rotated', sessionVersion: 0 })
    expect(writes).not.toHaveBeenCalled()
  })

  it('imports a switched account as one local boundary without writing storage', async () => {
    await useAuthStore.getState().setAuth(auth())
    const before = useAuthStore.getState().sessionVersion
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('B', 'session-B')))
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    storageEvent(AUTH_KEY)
    expect(useAuthStore.getState()).toMatchObject({ user: { id: 'B' }, sessionId: 'session-B', accessToken: 'access-B', sessionVersion: before + 1 })
    storageEvent(AUTH_KEY)
    expect(useAuthStore.getState().sessionVersion).toBe(before + 1)
    expect(writes).not.toHaveBeenCalled()
  })

  it('treats a new marker for the same account as a new login', async () => {
    await useAuthStore.getState().setAuth(auth())
    const before = useAuthStore.getState().sessionVersion
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'another-login-A')))
    storageEvent(AUTH_KEY)
    expect(useAuthStore.getState()).toMatchObject({ user: { id: 'A' }, sessionId: 'another-login-A', sessionVersion: before + 1 })
  })

  it('imports a peer token rotation without changing the session or local avatar', async () => {
    await useAuthStore.getState().setAuth(auth())
    const { sessionId, sessionVersion } = useAuthStore.getState()
    useAuthStore.setState({ user: { ...auth().user, avatarUrl: '/avatars/local.png' } })
    localStorage.setItem(tokenKey(sessionId!), JSON.stringify(tokens('A', sessionId!)))
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    storageEvent(tokenKey(sessionId!))
    expect(useAuthStore.getState()).toMatchObject({ sessionId, sessionVersion, user: { id: 'A', avatarUrl: '/avatars/local.png' }, accessToken: 'access-A-rotated', refreshToken: 'refresh-A-rotated' })
    expect(writes).not.toHaveBeenCalled()
  })

  it('reads current storage instead of replaying the older event payload', async () => {
    await useAuthStore.getState().setAuth(auth())
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('C', 'latest-C')))
    storageEvent(AUTH_KEY, JSON.stringify(envelope('B', 'old-B')))
    expect(useAuthStore.getState()).toMatchObject({ user: { id: 'C' }, sessionId: 'latest-C', accessToken: 'access-C' })
    expect(JSON.parse(localStorage.getItem(AUTH_KEY)!).state.sessionId).toBe('latest-C')
  })

  it.each([{ name: 'logout record', mode: 'record' }, { name: 'removed key', mode: 'remove' }, { name: 'storage clear', mode: 'clear' }])('imports $name and prevents old refresh from restoring it', async ({ mode }) => {
    await useAuthStore.getState().setAuth(auth())
    const { sessionId, sessionVersion } = useAuthStore.getState()
    if (mode === 'record') localStorage.setItem(AUTH_KEY, JSON.stringify({ state: { user: null, accessToken: null, refreshToken: null, sessionId: null }, version: 0 }))
    else if (mode === 'remove') localStorage.removeItem(AUTH_KEY)
    else localStorage.clear()
    storageEvent(mode === 'clear' ? null : AUTH_KEY)
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null, sessionId: null, sessionVersion: sessionVersion + 1 })
    expect(useAuthStore.getState().refreshAuth({ ...auth(), accessToken: 'late-A' }, sessionVersion)).toBe(false)
    expect(localStorage.getItem(tokenKey(sessionId!))).toBeNull()
  })

  it('keeps rotations out of the authoritative login record and preserves the marker', async () => {
    await useAuthStore.getState().setAuth(auth())
    const original = localStorage.getItem(AUTH_KEY)
    const { sessionId, sessionVersion } = useAuthStore.getState()
    expect(useAuthStore.getState().refreshAuth({ ...auth(), accessToken: 'new-A', refreshToken: 'new-refresh-A' }, sessionVersion)).toBe(true)
    expect(useAuthStore.getState()).toMatchObject({ sessionId, sessionVersion, accessToken: 'new-A', refreshToken: 'new-refresh-A' })
    expect(localStorage.getItem(AUTH_KEY)).toBe(original)
    expect(JSON.parse(localStorage.getItem(tokenKey(sessionId!))!)).toEqual({ sessionId, userId: 'A', accessToken: 'new-A', refreshToken: 'new-refresh-A' })
  })

  it('does not let a late token write overwrite a newer login during persistence', async () => {
    await useAuthStore.getState().setAuth(auth())
    const { sessionId, sessionVersion } = useAuthStore.getState()
    const setItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      setItem.call(this, key, value)
      if (key === tokenKey(sessionId!)) {
        setItem.call(this, AUTH_KEY, JSON.stringify(envelope('B', 'session-B')))
        setItem.call(this, tokenKey('session-B'), JSON.stringify(tokens('B', 'session-B')))
      }
    })
    expect(useAuthStore.getState().refreshAuth({ ...auth(), accessToken: 'late-A' }, sessionVersion)).toBe(false)
    expect(useAuthStore.getState()).toMatchObject({ user: { id: 'B' }, accessToken: 'access-B-rotated', sessionId: 'session-B' })
    expect(localStorage.getItem(tokenKey(sessionId!))).toBeNull()
    expect(JSON.parse(localStorage.getItem(tokenKey('session-B'))!).refreshToken).toBe('refresh-B-rotated')
    expect(JSON.parse(localStorage.getItem(AUTH_KEY)!).state.sessionId).toBe('session-B')
  })

  it('does not write raw avatar updates or restore tokens from an inactive session', async () => {
    await useAuthStore.getState().setAuth(auth())
    const { sessionId } = useAuthStore.getState()
    const original = localStorage.getItem(AUTH_KEY)
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    useAuthStore.setState({ user: { ...auth().user, avatarUrl: '/avatars/local.png' } })
    expect(writes).not.toHaveBeenCalled()
    expect(localStorage.getItem(AUTH_KEY)).toBe(original)
    await useAuthStore.getState().clearAuth()
    localStorage.setItem(tokenKey(sessionId!), JSON.stringify(tokens('A', sessionId!)))
    storageEvent(tokenKey(sessionId!))
    expect(syncAuthFromStorage()).toBe(true)
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, sessionId: null })
  })

  it('cleans only the previous session token record on explicit logout', async () => {
    await useAuthStore.getState().setAuth(auth())
    const { sessionId, sessionVersion } = useAuthStore.getState()
    useAuthStore.getState().refreshAuth({ ...auth(), refreshToken: 'new-refresh-A' }, sessionVersion)
    localStorage.setItem(tokenKey('unrelated-B'), JSON.stringify(tokens('B', 'unrelated-B')))
    await useAuthStore.getState().clearAuth()
    expect(localStorage.getItem(tokenKey(sessionId!))).toBeNull()
    expect(localStorage.getItem(tokenKey('unrelated-B'))).not.toBeNull()
    expect(localStorage.getItem(loginKey(sessionId!))).toBe('expired')
    expect(localStorage.getItem(AUTH_KEY)).not.toContain('access-A')
    expect(localStorage.getItem(AUTH_KEY)).not.toContain('refresh-A')
  })

  it('ignores unrelated keys and sessionStorage events', async () => {
    await useAuthStore.getState().setAuth(auth())
    const before = useAuthStore.getState()
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('B', 'session-B')))
    storageEvent('unrelated-key')
    storageEvent(AUTH_KEY, null, sessionStorage)
    expect(useAuthStore.getState()).toBe(before)
  })

  it.each([
    { name: 'legacy without marker', value: JSON.stringify({ state: auth(), version: 0 }) },
    { name: 'malformed json', value: '{invalid' },
    { name: 'invalid user shape', value: JSON.stringify({ state: { ...auth(), user: { id: 'A' }, sessionId: 'session-A' } }) },
    { name: 'missing refresh token', value: JSON.stringify({ state: { ...auth(), refreshToken: null, sessionId: 'session-A' } }) },
  ])('requires a new login for $name without echoing storage', async ({ value }) => {
    await useAuthStore.getState().setAuth(auth())
    localStorage.setItem(AUTH_KEY, value)
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    expect(syncAuthFromStorage()).toBe(true)
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null, sessionId: null })
    expect(writes).not.toHaveBeenCalled()
    expect(localStorage.getItem(AUTH_KEY)).toBe(value)
  })

  it('reports unavailable storage without changing the current memory session', async () => {
    await useAuthStore.getState().setAuth(auth())
    const before = useAuthStore.getState()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Unavailable', 'SecurityError') })
    expect(syncAuthFromStorage()).toBe(false)
    expect(useAuthStore.getState()).toBe(before)
    expect(useAuthStore.getState().refreshAuth({ ...auth(), accessToken: 'new-A' }, before.sessionVersion)).toBe(false)
  })

  it('does not claim a refresh was persisted when its token write fails', async () => {
    await useAuthStore.getState().setAuth(auth())
    const before = useAuthStore.getState()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    expect(useAuthStore.getState().refreshAuth({ ...auth(), accessToken: 'new-A' }, before.sessionVersion)).toBe(false)
    expect(useAuthStore.getState()).toBe(before)
  })

  it('expires only its session token record and preserves the authoritative login pointer', async () => {
    await useAuthStore.getState().setAuth(auth())
    const base = localStorage.getItem(AUTH_KEY)
    const { sessionId, sessionVersion } = useAuthStore.getState()
    expect(await useAuthStore.getState().expireAuth(sessionVersion)).toBe(true)
    expect(localStorage.getItem(AUTH_KEY)).toBe(base)
    expect(localStorage.getItem(loginKey(sessionId!))).toBe('expired')
    expect(localStorage.getItem(tokenKey(sessionId!))).toBeNull()
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null, sessionVersion: sessionVersion + 1 })
    await useAuthStore.getState().setAuth(auth('B'))
    expect(localStorage.getItem(loginKey(sessionId!))).toBeNull()
    expect(localStorage.getItem(tokenKey(sessionId!))).toBeNull()
    expect(useAuthStore.getState().user?.id).toBe('B')
  })

  it('imports a matching peer expiry event as a logout boundary', async () => {
    await useAuthStore.getState().setAuth(auth())
    const { sessionId, sessionVersion } = useAuthStore.getState()
    localStorage.setItem(tokenKey(sessionId!), JSON.stringify({ sessionId, userId: 'A', expired: true }))
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    storageEvent(tokenKey(sessionId!))
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null, sessionId: null, sessionVersion: sessionVersion + 1 })
    expect(writes).not.toHaveBeenCalled()
  })

  it('cannot erase a newer login when expiry persistence races the account change', async () => {
    await useAuthStore.getState().setAuth(auth())
    const { sessionId, sessionVersion } = useAuthStore.getState()
    const setItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      setItem.call(this, key, value)
      if (key === loginKey(sessionId!)) setItem.call(this, AUTH_KEY, JSON.stringify(envelope('B', 'session-B')))
    })
    expect(await useAuthStore.getState().expireAuth(sessionVersion)).toBe(false)
    expect(JSON.parse(localStorage.getItem(AUTH_KEY)!).state.sessionId).toBe('session-B')
    expect(localStorage.getItem(tokenKey(sessionId!))).toBeNull()
    expect(useAuthStore.getState()).toMatchObject({ user: { id: 'B' }, accessToken: 'access-B' })
  })

  it('ends the local session on failed expiry persistence without restoring it from the old record', async () => {
    await useAuthStore.getState().setAuth(auth())
    const base = localStorage.getItem(AUTH_KEY)
    const before = useAuthStore.getState().sessionVersion
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    expect(await useAuthStore.getState().expireAuth(before)).toBe(true)
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null, sessionVersion: before + 1 })
    expect(syncAuthFromStorage()).toBe(true)
    expect(useAuthStore.getState().user).toBeNull()
    expect(localStorage.getItem(AUTH_KEY)).toBe(base)
    write.mockRestore()
    await useAuthStore.getState().setAuth(auth())
    expect(useAuthStore.getState().user?.id).toBe('A')
  })

  it('expires only local memory when storage becomes unreadable', async () => {
    await useAuthStore.getState().setAuth(auth())
    const version = useAuthStore.getState().sessionVersion
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Unavailable', 'SecurityError') })
    expect(await useAuthStore.getState().expireAuth(version)).toBe(true)
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null, sessionVersion: version + 1 })
    read.mockRestore()
    expect(syncAuthFromStorage()).toBe(true)
    expect(useAuthStore.getState().user).toBeNull()
  })

  it.each([
    { name: 'different session', value: tokens('A', 'other-session') },
    { name: 'different owner', value: tokens('B', 'session-A') },
    { name: 'incomplete tokens', value: { sessionId: 'session-A', userId: 'A', accessToken: 'partial-A' } },
  ])('ignores a token record with $name', ({ value }) => {
    localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'session-A')))
    localStorage.setItem(tokenKey('session-A'), JSON.stringify(value))
    expect(syncAuthFromStorage()).toBe(true)
    expect(useAuthStore.getState()).toMatchObject({ user: { id: 'A' }, sessionId: 'session-A', accessToken: 'access-A', refreshToken: 'refresh-A' })
  })

  it('rejects login before changing memory when the authoritative storage write fails', async () => {
    await useAuthStore.getState().setAuth(auth())
    const before = useAuthStore.getState()
    const base = localStorage.getItem(AUTH_KEY)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    await expect(useAuthStore.getState().setAuth(auth('B'))).rejects.toThrow('Не удалось сохранить сессию: хранилище браузера недоступно или заполнено.')
    expect(useAuthStore.getState()).toBe(before)
    expect(localStorage.getItem(AUTH_KEY)).toBe(base)
    expect(syncAuthFromStorage()).toBe(true)
    expect(useAuthStore.getState()).toBe(before)
  })

  it('keeps a failed persistent logout local for current login', async () => {
    await useAuthStore.getState().setAuth(auth())
    const version = useAuthStore.getState().sessionVersion
    const base = localStorage.getItem(AUTH_KEY)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    await useAuthStore.getState().clearAuth()
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null, sessionId: null, sessionVersion: version + 1 })
    expect(syncAuthFromStorage()).toBe(true)
    storageEvent(AUTH_KEY)
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null, sessionId: null, sessionVersion: version + 1 })
    expect(localStorage.getItem(AUTH_KEY)).toBe(base)
  })

  it.each([{ name: 'another account', id: 'B' }, { name: 'the same account with a new marker', id: 'A' }])('refuses an old logout after an undelivered login for $name', async ({ id }) => {
    await useAuthStore.getState().setAuth(auth())
    const version = useAuthStore.getState().sessionVersion
    const base = JSON.stringify(envelope(id, 'peer-login'))
    const peerTokens = JSON.stringify(tokens(id, 'peer-login'))
    localStorage.setItem(AUTH_KEY, base)
    localStorage.setItem(tokenKey('peer-login'), peerTokens)
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    expect(await useAuthStore.getState().clearAuth()).toBe(false)
    expect(useAuthStore.getState()).toMatchObject({ user: { id }, sessionId: 'peer-login', sessionVersion: version + 1 })
    expect(localStorage.getItem(AUTH_KEY)).toBe(base)
    expect(localStorage.getItem(tokenKey('peer-login'))).toBe(peerTokens)
    expect(writes).not.toHaveBeenCalled()
  })

  it('drops a v1 login on reload even if logout could only remove storage keys', async () => {
    await useAuthStore.getState().setAuth(auth())
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })

    expect(await useAuthStore.getState().clearAuth()).toBe(true)
    vi.resetModules()
    expect((await import('./auth')).useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null })
  })

  it('propagates a session logout marker before token cleanup reaches a peer', async () => {
    await useAuthStore.getState().setAuth(auth())
    const { sessionId, sessionVersion } = useAuthStore.getState()
    localStorage.setItem(tokenKey(sessionId!), JSON.stringify(tokens('A', sessionId!)))
    localStorage.setItem(loginKey(sessionId!), 'expired')
    storageEvent(loginKey(sessionId!))
    expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, sessionVersion: sessionVersion + 1 })
  })

  it('keeps a peer login written between logout validation and persistence', async () => {
    await useAuthStore.getState().setAuth(auth('A'))
    const { sessionVersion } = useAuthStore.getState()
    const peer = JSON.stringify(envelope('B', 'peer-session'))
    const write = Storage.prototype.setItem
    let interleaved = false
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (!interleaved) {
        interleaved = true
        write.call(this, AUTH_KEY, peer)
      }
      write.call(this, key, value)
    })

    expect(await useAuthStore.getState().clearAuth(sessionVersion)).toBe(false)
    expect(interleaved).toBe(true)
    expect(localStorage.getItem(AUTH_KEY)).toBe(peer)
    expect(useAuthStore.getState()).toMatchObject({ user: { id: 'B' }, refreshToken: 'refresh-B' })
  })

  it.each(['new', 'legacy'])('keeps a signed-out %s login closed after a late peer rotation and reload', async (mode) => {
    if (mode === 'legacy') {
      localStorage.setItem(AUTH_KEY, JSON.stringify(envelope('A', 'old-A')))
      syncAuthFromStorage()
    } else {
      await useAuthStore.getState().setAuth(auth('A'))
    }
    const { sessionId, sessionVersion } = useAuthStore.getState()
    expect(await useAuthStore.getState().clearAuth(sessionVersion)).toBe(true)
    localStorage.setItem(tokenKey(sessionId!), JSON.stringify(tokens('A', sessionId!, 'late')))

    vi.resetModules()
    const reloaded = (await import('./auth')).useAuthStore.getState()
    expect(reloaded).toMatchObject({ user: null, accessToken: null, refreshToken: null })
  })

  it('rejects an explicitly stale logout version without changing the current session', async () => {
    await useAuthStore.getState().setAuth(auth())
    const oldVersion = useAuthStore.getState().sessionVersion
    await useAuthStore.getState().setAuth(auth('B'))
    const current = useAuthStore.getState()
    const base = localStorage.getItem(AUTH_KEY)
    expect(await useAuthStore.getState().clearAuth(oldVersion)).toBe(false)
    expect(useAuthStore.getState()).toBe(current)
    expect(localStorage.getItem(AUTH_KEY)).toBe(base)
  })
})
