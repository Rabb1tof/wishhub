import { create } from 'zustand'
import type { AuthResponse, AuthResponseRaw, User } from '@/types/auth'
import { withSessionLock } from './sessionLock'

interface StoredAuth {
  user: User | null
  accessToken: string | null
  refreshToken: string | null
  sessionId: string | null
}

interface AuthState extends StoredAuth {
  sessionVersion: number
  logoutNotPersisted: boolean
  setAuth: (payload: AuthResponse, expectedVersion?: number, signal?: AbortSignal) => Promise<boolean>
  clearAuth: (expectedVersion?: number) => Promise<boolean>
  refreshAuth: (payload: AuthResponse, expectedVersion: number) => boolean
  expireAuth: (expectedVersion: number, failedTokens?: Pick<StoredAuth, 'accessToken' | 'refreshToken'>) => Promise<boolean>
}

const AUTH_KEY = 'wishhub-auth'
const LOGIN_PREFIX = `${AUTH_KEY}:login:`
const loginKey = (sessionId: string) => LOGIN_PREFIX + sessionId
let locallyExpiredSessionId: string | null = null
const tokenKey = (sessionId: string) => `${AUTH_KEY}:tokens:${sessionId}`
const anonymous: StoredAuth = { user: null, accessToken: null, refreshToken: null, sessionId: null }
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const nonblank = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0

export class SessionStorageError extends Error {
  constructor(cause: unknown) {
    super('Не удалось сохранить сессию: хранилище браузера недоступно или заполнено.', { cause })
  }
}

function parseAuth(raw: string | null): StoredAuth {
  if (!raw) return anonymous
  try {
    const envelope: unknown = JSON.parse(raw)
    const state = record(envelope) && record(envelope.state) ? envelope.state : null
    if (!state || !record(state.user) || !nonblank(state.sessionId)
      || !nonblank(state.user.id) || typeof state.user.username !== 'string' || typeof state.user.displayName !== 'string'
      || (state.user.avatarUrl != null && typeof state.user.avatarUrl !== 'string')) return anonymous
    const accessToken = nonblank(state.accessToken) ? state.accessToken : null
    const refreshToken = nonblank(state.refreshToken) ? state.refreshToken : null
    if ((!accessToken || !refreshToken) && !(record(envelope) && envelope.version === 1)) return anonymous
    return {
      sessionId: state.sessionId, accessToken, refreshToken,
      user: { id: state.user.id, username: state.user.username, displayName: state.user.displayName,
        avatarUrl: typeof state.user.avatarUrl === 'string' ? state.user.avatarUrl : undefined },
    }
  } catch {
    return anonymous
  }
}

// The base key alone decides which login is current. Refresh never writes it.
function readBase(): StoredAuth | undefined {
  try { return parseAuth(localStorage.getItem(AUTH_KEY)) } catch { return undefined }
}

function readStoredAuth(): StoredAuth | undefined {
  try {
    const base = readBase()
    if (!base) return undefined
    if (!base.sessionId || !base.user) return base
    // The login record is created only by sign-in. A delayed token rotation cannot recreate it.
    const login = localStorage.getItem(loginKey(base.sessionId))
    if (login === 'expired') return anonymous
    const initial = login ? parseAuth(login) : base // v0 kept its initial pair in the base key.
    if (!initial.accessToken || !initial.refreshToken || initial.sessionId !== base.sessionId || initial.user?.id !== base.user.id) return anonymous
    const raw = localStorage.getItem(tokenKey(base.sessionId))
    if (!raw) return initial
    try {
      const tokens: unknown = JSON.parse(raw)
      if (record(tokens) && tokens.sessionId === base.sessionId && tokens.userId === base.user.id) {
        if (tokens.expired === true) return anonymous
        if (nonblank(tokens.accessToken) && nonblank(tokens.refreshToken)) {
          return { ...base, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken }
        }
      }
    } catch { /* An invalid token record cannot replace the current login. */ }
    return initial
  } catch {
    return undefined
  }
}

function removeTokens(sessionId: string | null): void {
  if (!sessionId) return
  try { localStorage.removeItem(tokenKey(sessionId)) } catch { /* Storage may be unavailable. */ }
}

function removeLogin(sessionId: string | null): void {
  if (!sessionId) return
  try { localStorage.removeItem(loginKey(sessionId)) } catch { /* Storage may be unavailable. */ }
}

export const mapAuthResponseFromApi = (raw: AuthResponseRaw | AuthResponse): AuthResponse => {
  if ('accessToken' in raw) return raw
  return {
    accessToken: raw.AccessToken,
    refreshToken: raw.RefreshToken,
    expiresAt: raw.ExpiresAt,
    user: { id: raw.User.Id, username: raw.User.Username, displayName: raw.User.DisplayName, avatarUrl: raw.User.AvatarUrl },
  }
}

export const useAuthStore = create<AuthState>()((set, get) => ({
  ...(readStoredAuth() ?? anonymous),
  sessionVersion: 0,
  logoutNotPersisted: false,
  setAuth: ({ user, accessToken, refreshToken }, expectedVersion, signal) => withSessionLock(() => {
    if (signal?.aborted) return false
    if (!syncAuthFromStorage()) throw new Error('Не удалось прочитать сохранённую сессию.')
    const previous = get()
    if (expectedVersion !== undefined && previous.sessionVersion !== expectedVersion) return false
    const sessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('')
    const next = { user, accessToken, refreshToken, sessionId }
    const previousId = readBase()?.sessionId ?? previous.sessionId
    // Previous versions could leave more than one login record. The lock excludes pending sign-ins.
    const oldLogins = Object.keys(localStorage).filter(key => key.startsWith(LOGIN_PREFIX))
    try {
      localStorage.setItem(loginKey(sessionId), JSON.stringify({ state: next, version: 0 }))
      localStorage.setItem(AUTH_KEY, JSON.stringify({ state: { sessionId, user }, version: 1 }))
    } catch (error) {
      removeLogin(sessionId)
      throw error
    }
    for (const key of oldLogins) {
      const oldId = key.slice(LOGIN_PREFIX.length)
      removeLogin(oldId)
      removeTokens(oldId)
    }
    removeTokens(previousId) // A v0 session may have rotated tokens but no login record.
    set({ ...next, sessionVersion: previous.sessionVersion + 1, logoutNotPersisted: false })
    return true
  }).catch((cause: unknown) => { throw new SessionStorageError(cause) }),
  clearAuth: (expectedVersion = get().sessionVersion) => get().expireAuth(expectedVersion),
  refreshAuth: ({ user, accessToken, refreshToken }, expectedVersion) => {
    if (!syncAuthFromStorage()) return false
    const current = get()
    if (current.sessionVersion !== expectedVersion || current.user?.id !== user.id || !current.sessionId) return false
    try {
      localStorage.setItem(tokenKey(current.sessionId), JSON.stringify({ sessionId: current.sessionId, userId: user.id, accessToken, refreshToken }))
    } catch {
      return false
    }
    const readable = syncAuthFromStorage()
    const latest = get()
    if (!readable || latest.sessionVersion !== expectedVersion || latest.sessionId !== current.sessionId) {
      removeTokens(current.sessionId)
      return false
    }
    return true
  },
  expireAuth: async (expectedVersion, failedTokens) => {
    const isExpectedSession = (state: AuthState) => state.sessionVersion === expectedVersion &&
      (!failedTokens || (state.accessToken === failedTokens.accessToken && state.refreshToken === failedTokens.refreshToken))
    const clearLocal = (logoutNotPersisted = false) => {
      const current = get()
      if (!current.sessionId || !isExpectedSession(current)) return false
      // A readable but unwritable old record must not restore this local session.
      locallyExpiredSessionId = current.sessionId
      set({ ...anonymous, sessionVersion: current.sessionVersion + 1, logoutNotPersisted })
      return true
    }
    syncAuthFromStorage()
    const current = get()
    if (!current.sessionId || !isExpectedSession(current)) return false
    const sessionId = current.sessionId
    const base = readBase()
    const legacy = !!base?.accessToken
    if (legacy) {
      // v0 stores credentials in the shared pointer. Delete it under the same lock as sign-in.
      try {
        return await withSessionLock(() => {
          if (!syncAuthFromStorage()) return clearLocal(true)
          if (!isExpectedSession(get()) || readBase()?.sessionId !== sessionId) return false
          localStorage.removeItem(AUTH_KEY)
          removeLogin(sessionId)
          removeTokens(sessionId)
          return clearLocal()
        })
      } catch {
        // If IndexedDB is blocked, the existing per-session marker still works without a lock.
        syncAuthFromStorage()
        if (!isExpectedSession(get())) return false
      }
    }
    try {
      localStorage.setItem(loginKey(sessionId), 'expired')
    } catch {
      if (!base || legacy) return clearLocal(true)
      // A v1 pointer contains no credentials without its per-session login record.
      try { localStorage.removeItem(loginKey(sessionId)) } catch { return clearLocal(true) }
    }
    locallyExpiredSessionId = sessionId
    removeTokens(sessionId)
    if (!syncAuthFromStorage()) return clearLocal()
    const pointer = readBase()
    if (pointer && pointer.sessionId !== sessionId) removeLogin(sessionId)
    return get().user === null
  },
}))

export function syncAuthFromStorage(): boolean {
  const persisted = readStoredAuth()
  if (!persisted) return false
  // Apply the local block after reading storage so a durable logout can clear the warning.
  const visible = persisted.sessionId && persisted.sessionId === locallyExpiredSessionId ? anonymous : persisted
  const current = useAuthStore.getState()
  const changedSession = visible.sessionId !== current.sessionId || visible.user?.id !== current.user?.id
  if (changedSession) {
    useAuthStore.setState({ ...visible, sessionVersion: current.sessionVersion + 1, logoutNotPersisted: false })
  } else if (visible.accessToken !== current.accessToken || visible.refreshToken !== current.refreshToken) {
    // Keep local profile edits and the existing cache during a token rotation.
    useAuthStore.setState({ accessToken: visible.accessToken, refreshToken: visible.refreshToken })
  } else if (current.logoutNotPersisted && !persisted.sessionId) {
    useAuthStore.setState({ logoutNotPersisted: false })
  }
  return true
}

if (typeof window !== 'undefined') {
  const onStorage = (event: StorageEvent) => {
    try { if (event.storageArea !== window.localStorage) return } catch { return }
    const current = useAuthStore.getState()
    const sessionId = current.sessionId ?? (current.logoutNotPersisted ? locallyExpiredSessionId : null)
    if (event.key === null || event.key === AUTH_KEY || (sessionId && (event.key === tokenKey(sessionId) || event.key === loginKey(sessionId)))) syncAuthFromStorage()
  }
  window.addEventListener('storage', onStorage)
  if (import.meta.hot) import.meta.hot.dispose(() => window.removeEventListener('storage', onStorage))
}
