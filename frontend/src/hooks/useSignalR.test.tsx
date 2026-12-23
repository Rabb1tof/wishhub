import { StrictMode } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from '@/store/auth'
import { showBrowserNotification } from '@/utils/notifications'
import { stopConnection, useSignalR } from './useSignalR'

const transport = vi.hoisted(() => {
  class Connection {
    state = 'Disconnected'
    handlers = new Map<string, (payload: unknown) => void>()
    finishStart: () => void = () => {}
    rejectStart: (error: Error) => void = () => {}
    url = ''
    tokenFactory?: () => string | Promise<string>
    start = vi.fn(() => {
      this.state = 'Connecting'
      return new Promise<void>((resolve, reject) => {
        this.finishStart = () => { this.state = 'Connected'; resolve() }
        this.rejectStart = reject
      })
    })
    stop = vi.fn(async () => { this.state = 'Disconnected' })
    on = vi.fn((name: string, handler: (payload: unknown) => void) => { this.handlers.set(name, handler) })
    onreconnected = vi.fn()
    close: (error?: Error) => void = () => {}
    onclose = vi.fn((handler: (error?: Error) => void) => { this.close = handler })
    emit(name: string, payload: unknown = {}) { this.handlers.get(name)?.(payload) }
  }
  const connections: Connection[] = []
  class Builder {
    connection = new Connection()
    withUrl(url: string, options: { accessTokenFactory?: () => string | Promise<string> }) {
      this.connection.url = url
      this.connection.tokenFactory = options.accessTokenFactory
      return this
    }
    withAutomaticReconnect() { return this }
    configureLogging() { return this }
    build() { connections.push(this.connection); return this.connection }
  }
  return { connections, Builder }
})

vi.mock('@microsoft/signalr', () => ({ HubConnectionBuilder: transport.Builder, LogLevel: { Warning: 3 } }))
vi.mock('@/utils/notifications', () => ({ showBrowserNotification: vi.fn() }))

const userA = { id: 'user-a', username: 'anna', displayName: 'Anna' }
const userB = { id: 'user-b', username: 'boris', displayName: 'Boris' }
let client: QueryClient

function Consumer() {
  useSignalR()
  const location = useLocation()
  return <output data-testid="route">{location.pathname}{location.search}</output>
}

function mount() {
  return render(<StrictMode><QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/wishlist']}><Consumer /></MemoryRouter>
  </QueryClientProvider></StrictMode>)
}

function login(user = userA, token = 'access-a') {
  return useAuthStore.getState().setAuth({ user, accessToken: token, refreshToken: `refresh-${user.id}`, expiresAt: '2030-01-01T00:00:00Z' })
}

beforeEach(async () => {
  await stopConnection()
  await useAuthStore.getState().clearAuth()
  transport.connections.length = 0
  vi.clearAllMocks()
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
})

afterEach(async () => {
  cleanup()
  await useAuthStore.getState().clearAuth()
  await act(async () => {
    for (const connection of transport.connections) connection.finishStart()
  })
  await stopConnection()
  client.clear()
  vi.restoreAllMocks()
})

describe('SignalR session lifecycle', () => {
  it('starts one connection across strict effect remounts and reads the refreshed token at reconnect', async () => {
    await login()
    mount()
    expect(transport.connections).toHaveLength(1)
    const connection = transport.connections[0]
    await act(async () => { connection.finishStart() })
    expect(connection.url).toBe('/hubs/chat')
    expect(await connection.tokenFactory?.()).toBe('access-a')
    const sessionVersion = useAuthStore.getState().sessionVersion
    await act(async () => {
      expect(useAuthStore.getState().refreshAuth({
        user: userA, accessToken: 'access-refreshed', refreshToken: 'refresh-next', expiresAt: '2030-01-01T01:00:00Z',
      }, sessionVersion)).toBe(true)
    })
    expect(useAuthStore.getState().sessionVersion).toBe(sessionVersion)
    expect(await connection.tokenFactory?.()).toBe('access-refreshed')
    expect(transport.connections).toHaveLength(1)
    expect(connection.stop).not.toHaveBeenCalled()
  })

  it('recovers a message received between the initial history load and the first connection', async () => {
    await login()
    mount()
    const messages = ['first']
    const history = new QueryObserver(client, {
      queryKey: ['messages', userB.id],
      queryFn: async () => [...messages],
      staleTime: Infinity,
    })
    const unsubscribe = history.subscribe(() => {})
    try {
      await waitFor(() => expect(history.getCurrentResult().data).toEqual(['first']))
      messages.push('during handshake')
      await act(async () => { transport.connections[0].finishStart() })
      await waitFor(() => expect(history.getCurrentResult().data).toEqual(['first', 'during handshake']))
    } finally {
      unsubscribe()
    }
  })

  it.each(['first connection', 'incoming message'] as const)('recovers a new dialog during the initial fetch on %s', async (event) => {
    await login()
    mount()
    const hub = transport.connections[0]
    if (event === 'incoming message') await act(async () => { hub.finishStart() })
    let finishFirst!: (dialogs: string[]) => void
    const firstFetch = new Promise<string[]>(resolve => { finishFirst = resolve })
    const getDialogs = vi.fn().mockReturnValueOnce(firstFetch).mockResolvedValue([userB.id])
    const dialogs = new QueryObserver(client, { queryKey: ['dialogs'], queryFn: getDialogs })
    const unsubscribe = dialogs.subscribe(() => {})
    try {
      await act(async () => {
        if (event === 'first connection') hub.finishStart()
        else hub.emit('ReceiveMessage', { senderId: userB.id, receiverId: userA.id, content: 'First message' })
        hub.emit('ReceiveMessage', { senderId: userB.id, receiverId: userA.id, content: 'Second message' })
      })
      expect(getDialogs).toHaveBeenCalledTimes(1)
      await act(async () => { finishFirst([]) })
      await waitFor(() => expect(dialogs.getCurrentResult().data).toEqual([userB.id]))
      expect(getDialogs).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribe()
    }
  })

  it('replaces a stalled background dialog fetch when a new message arrives', async () => {
    await login()
    mount()
    const hub = transport.connections[0]
    await act(async () => { hub.finishStart() })
    let finishOld!: (data: string[]) => void
    const oldFetch = new Promise<string[]>(resolve => { finishOld = resolve })
    let oldSignal: AbortSignal | undefined
    const getDialogs = vi.fn(({ signal }: { signal: AbortSignal }) => {
      if (oldSignal) return Promise.resolve([userB.id])
      oldSignal = signal
      return oldFetch
    })
    const dialogs = new QueryObserver(client, { queryKey: ['dialogs'], initialData: [] as string[], queryFn: getDialogs })
    const unsubscribe = dialogs.subscribe(() => {})
    try {
      expect(oldSignal?.aborted).toBe(false)
      await act(async () => { hub.emit('ReceiveMessage', { senderId: userB.id, receiverId: userA.id, content: 'Hello' }) })
      expect(oldSignal?.aborted).toBe(true)
      expect(getDialogs).toHaveBeenCalledTimes(2)
      expect(dialogs.getCurrentResult().data).toEqual([userB.id])
      await act(async () => { finishOld([]) })
      expect(dialogs.getCurrentResult().data).toEqual([userB.id])
    } finally {
      unsubscribe()
      finishOld([])
    }
  })

  it('drops a pending dialog refresh when its session ends', async () => {
    await login()
    mount()
    let finishFirst!: (dialogs: string[]) => void
    const getDialogs = vi.fn(() => new Promise<string[]>(resolve => { finishFirst = resolve }))
    const dialogs = new QueryObserver(client, { queryKey: ['dialogs'], queryFn: getDialogs })
    const unsubscribe = dialogs.subscribe(() => {})
    try {
      await act(async () => { transport.connections[0].finishStart() })
      await act(async () => { await login(userB) })
      await act(async () => { finishFirst([]) })
      expect(dialogs.getCurrentResult().data).toEqual([])
      expect(getDialogs).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })

  it.each([
    { outcome: 'succeeds', intermediate: 1 },
    { outcome: 'fails', intermediate: 0 },
  ])('coalesces a burst into one trailing dialog fetch when the replacement $outcome', async ({ outcome, intermediate }) => {
    await login()
    mount()
    const hub = transport.connections[0]
    await act(async () => { hub.finishStart() })
    const requests: { signal: AbortSignal; finish: () => void; fail: () => void }[] = []
    let revision = 0
    const dialogs = new QueryObserver(client, {
      queryKey: ['dialogs'], initialData: 0,
      queryFn: ({ signal }) => {
        const snapshot = revision
        return new Promise<number>((resolve, reject) => {
          requests.push({ signal, finish: () => resolve(snapshot), fail: () => reject(new Error('Request timed out')) })
        })
      },
    })
    const unsubscribe = dialogs.subscribe(() => {})
    const message = () => {
      revision++
      hub.emit('ReceiveMessage', { id: String(revision), senderId: userB.id, receiverId: userA.id })
    }
    try {
      await act(async () => { message() })
      expect(requests[0].signal.aborted).toBe(true)
      await act(async () => { for (let i = 0; i < 7; i++) message() })
      expect(requests).toHaveLength(2)
      expect(requests[1].signal.aborted).toBe(false)

      await act(async () => {
        if (outcome === 'succeeds') requests[1].finish()
        else requests[1].fail()
      })
      expect(dialogs.getCurrentResult().data).toBe(intermediate)
      expect(requests).toHaveLength(3)
      await act(async () => { requests[2].finish(); requests[0].finish() })
      expect(dialogs.getCurrentResult().data).toBe(8)
      expect(requests).toHaveLength(3)
    } finally {
      unsubscribe()
      for (const request of requests) request.finish()
    }
  })

  it('starts a fresh connection after terminal close when the current session refreshes', async () => {
    await login()
    mount()
    const previous = transport.connections[0]
    await act(async () => { previous.finishStart() })
    const sessionVersion = useAuthStore.getState().sessionVersion
    act(() => { previous.state = 'Disconnected'; previous.close() })
    expect(transport.connections).toHaveLength(1)
    await act(async () => {
      expect(useAuthStore.getState().refreshAuth({
        user: userA, accessToken: 'access-refreshed', refreshToken: 'refresh-next', expiresAt: '2030-01-01T01:00:00Z',
      }, sessionVersion)).toBe(true)
    })
    expect(useAuthStore.getState().sessionVersion).toBe(sessionVersion)
    expect(transport.connections).toHaveLength(2)
    const current = transport.connections[1]
    await act(async () => { current.finishStart() })
    previous.close()
    expect(current.state).toBe('Connected')
    expect(current.stop).not.toHaveBeenCalled()
    expect(await current.tokenFactory?.()).toBe('access-refreshed')
    expect(await previous.tokenFactory?.()).toBe('')
  })

  it('stops a pending connection on logout even after the last consumer unmounts', async () => {
    await login()
    const mounted = mount()
    const connection = transport.connections[0]
    mounted.unmount()
    await act(async () => { await useAuthStore.getState().clearAuth() })
    expect(connection.stop).toHaveBeenCalled()
    await act(async () => { connection.finishStart() })
    expect(connection.state).toBe('Disconnected')
    expect(await connection.tokenFactory?.()).toBe('')
    const invalidation = vi.spyOn(client, 'invalidateQueries')
    connection.emit('ReceiveMessage', { senderId: userB.id, receiverId: userA.id, content: 'Old session event' })
    expect(invalidation).not.toHaveBeenCalled()
    expect(showBrowserNotification).not.toHaveBeenCalled()
  })

  it.each([
    { label: 'different account', user: userB },
    { label: 'new login for the same account', user: userA },
  ])('replaces a pending connection for $label and ignores its late completion and events', async ({ user }) => {
    await login()
    mount()
    const previous = transport.connections[0]
    await act(async () => { await login(user, 'access-next') })
    expect(previous.stop).toHaveBeenCalled()
    expect(transport.connections).toHaveLength(2)
    const current = transport.connections[1]
    await act(async () => { current.finishStart(); previous.finishStart() })
    expect(previous.state).toBe('Disconnected')
    previous.close()
    expect(current.state).toBe('Connected')
    expect(await previous.tokenFactory?.()).toBe('')
    expect(await current.tokenFactory?.()).toBe('access-next')
    const invalidation = vi.spyOn(client, 'invalidateQueries')
    for (const event of ['ReceiveMessage', 'MessageSent', 'MessageRead', 'ReceiveNotification']) {
      previous.emit(event, { senderId: 'peer', content: 'Late delivery', type: 'friend_request' })
    }
    expect(invalidation).not.toHaveBeenCalled()
    expect(showBrowserNotification).not.toHaveBeenCalled()
    current.emit('ReceiveMessage', { senderId: 'peer', receiverId: user.id, content: 'Current delivery' })
    expect(invalidation).toHaveBeenCalledWith({ queryKey: ['dialogs'] }, { cancelRefetch: false })
    expect(showBrowserNotification).toHaveBeenCalledWith('Новое сообщение', 'Current delivery', expect.any(Function))
  })

  it('ignores failure of an old start without disconnecting the current session', async () => {
    await login()
    mount()
    const previous = transport.connections[0]
    await act(async () => { await login(userB, 'access-b') })
    const current = transport.connections[1]
    expect(current).toBeDefined()
    await act(async () => { current.finishStart(); previous.rejectStart(new Error('Start cancelled')) })
    expect(current.state).toBe('Connected')
    expect(current.stop).not.toHaveBeenCalled()
    expect(await current.tokenFactory?.()).toBe('access-b')
  })

  it('routes a current notification through the router and ignores clicks after logout', async () => {
    await login()
    mount()
    const connection = transport.connections[0]
    await act(async () => { connection.finishStart() })
    connection.emit('ReceiveMessage', { senderId: userB.id, receiverId: userA.id, content: 'Hello' })
    const click = vi.mocked(showBrowserNotification).mock.calls[0][2]!
    act(() => { click() })
    expect(screen.getByTestId('route').textContent).toBe('/messages?user=user-b')
    connection.emit('ReceiveMessage', { senderId: 'other-peer', receiverId: userA.id, content: 'Later' })
    const lateClick = vi.mocked(showBrowserNotification).mock.calls[1][2]!
    await act(async () => { await useAuthStore.getState().clearAuth() })
    act(() => { lateClick() })
    expect(screen.getByTestId('route').textContent).toBe('/messages?user=user-b')
  })
})
