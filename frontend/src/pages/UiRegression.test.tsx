import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { AxiosError } from 'axios'
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import api from '@/api/client'
import { useChangePassword } from '@/api/useProfile'
import type { ReactNode } from 'react'
import { useAuthStore } from '@/store/auth'
import { SettingsPage } from './SettingsPage'
import { MessagesPage } from './MessagesPage'
import { FriendsPage } from './FriendsPage'
import { ProfilePage } from './ProfilePage'
import { WishlistPage } from './WishlistPage'

vi.mock('@/hooks/useSignalR', () => ({ useSignalR: vi.fn(), stopConnection: vi.fn() }))
vi.mock('@/utils/notifications', () => ({ requestNotificationPermission: vi.fn() }))
vi.mock('@/components/ConnectedAccountsSection', () => ({ ConnectedAccountsSection: () => null }))
const owner = { id: 'owner', username: 'owner', displayName: 'Owner' }
const friend = { id: 'friend', username: 'friend', displayName: 'Friend' }
const second = { id: 'second', username: 'second', displayName: 'Second' }
const originalAdapter = api.defaults.adapter
let client: QueryClient
let profile: typeof owner & { bio: string; wishlistPrivacy: string; avatarUrl?: string; wishlistItemCount: number; friendshipStatus: null }
let adapter: ReturnType<typeof vi.fn<AxiosAdapter>>
function response(config: InternalAxiosRequestConfig, data: unknown, status = 200) {
  return { config, data, status, statusText: String(status), headers: {} }
}
function fail(config: InternalAxiosRequestConfig, status = 503): never {
  throw new AxiosError('Unavailable', 'ERR_BAD_RESPONSE', config, undefined, response(config, {}, status))
}
function Location() { return <output data-testid="location">{useLocation().pathname}</output> }
function mount(path: string) {
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/settings" element={<SettingsPage />} />
    <Route path="/messages" element={<MessagesPage />} />
    <Route path="/friends" element={<FriendsPage />} />
    <Route path="/profile/:username" element={<ProfilePage />} />
    <Route path="/wishlist/:username" element={<WishlistPage />} />
    <Route path="/login" element={<p>Login page</p>} />
  </Routes><Location /></MemoryRouter></QueryClientProvider>)
}
beforeEach(async () => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } })
  profile = { ...owner, bio: 'Saved bio', wishlistPrivacy: 'friendsOnly', wishlistItemCount: 0, friendshipStatus: null }
  await useAuthStore.getState().setAuth({ user: owner, accessToken: 'test-token', refreshToken: 'test-refresh', expiresAt: '2099-01-01' })
  Element.prototype.scrollIntoView = vi.fn()
  adapter = vi.fn<AxiosAdapter>(async (config) => {
    if (config.url === '/messages/unread/count') return response(config, 0)
    if (config.url === '/users/me' && config.method === 'get') return response(config, { ...profile })
    if (config.url === '/messages/dialogs') return response(config, [])
    if (config.url === '/friends') return response(config, [{ id: 'relationship', user: friend }])
    if (config.url?.startsWith('/friends/requests')) return response(config, [])
    if (config.url?.startsWith('/messages/') && config.method === 'get') return response(config, [])
    throw new Error(`Unexpected request: ${config.method} ${config.url}`)
  })
  api.defaults.adapter = adapter
})
afterEach(async () => { cleanup(); client.clear(); api.defaults.adapter = originalAdapter; await useAuthStore.getState().clearAuth(); vi.restoreAllMocks() })

it('preserves dirty settings and selected privacy after an avatar refetch', async () => {
  const normal = adapter.getMockImplementation()!
  adapter.mockImplementation(async (config) => {
    if (config.url === '/users/me/avatar') { profile.avatarUrl = '/avatars/new.jpg'; return response(config, { avatarUrl: profile.avatarUrl }) }
    if (config.url === '/users/me' && config.method === 'put') return response(config, profile)
    return normal(config)
  })
  mount('/settings')
  const name = await screen.findByLabelText('Отображаемое имя') as HTMLInputElement
  expect((screen.getByLabelText('Приватность вишлиста') as HTMLSelectElement).value).toBe('friendsOnly')
  expect(name.maxLength).toBe(100)
  expect((screen.getByLabelText('О себе') as HTMLTextAreaElement).maxLength).toBe(500)
  fireEvent.change(name, { target: { value: 'Unsaved name' } })
  fireEvent.change(screen.getByLabelText('О себе'), { target: { value: 'Unsaved bio' } })
  fireEvent.change(screen.getByLabelText('Приватность вишлиста'), { target: { value: 'private' } })
  fireEvent.change(screen.getByLabelText('Фото профиля'), { target: { files: [new File(['photo'], 'avatar.jpg', { type: 'image/jpeg' })] } })
  await waitFor(() => expect(adapter.mock.calls.filter(([c]) => c.url === '/users/me' && c.method === 'get')).toHaveLength(2))
  await waitFor(() => expect(within(screen.getByRole('main')).getByRole('img', { name: 'Owner' }).getAttribute('src')).toBe('/avatars/new.jpg'))
  expect(name.value).toBe('Unsaved name')
  expect((screen.getByLabelText('О себе') as HTMLTextAreaElement).value).toBe('Unsaved bio')
  expect((screen.getByLabelText('Приватность вишлиста') as HTMLSelectElement).value).toBe('private')
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await screen.findByText('Профиль обновлён')
  const sent = adapter.mock.calls.find(([c]) => c.url === '/users/me' && c.method === 'put')![0]
  expect(JSON.parse(sent.data)).toEqual({ displayName: 'Unsaved name', bio: 'Unsaved bio', wishlistPrivacy: 'private' })
})

it('submits only changed settings and keeps peer privacy after a profile refetch', async () => {
  const normal = adapter.getMockImplementation()!
  profile.wishlistPrivacy = 'public'
  adapter.mockImplementation(async (config) => {
    if (config.url === '/users/me' && config.method === 'put') {
      Object.assign(profile, JSON.parse(config.data))
      return response(config, { ...profile })
    }
    return normal(config)
  })
  mount('/settings')
  const bio = await screen.findByLabelText('О себе') as HTMLTextAreaElement
  const privacy = screen.getByLabelText('Приватность вишлиста') as HTMLSelectElement
  fireEvent.change(bio, { target: { value: 'Revised bio' } })
  profile.wishlistPrivacy = 'private'
  await act(() => client.invalidateQueries({ queryKey: ['profile', 'me'] }))
  await waitFor(() => expect(privacy.value).toBe('private'))
  expect(bio.value).toBe('Revised bio')

  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await screen.findByText('Профиль обновлён')
  const sent = adapter.mock.calls.find(([config]) => config.method === 'put')![0]
  expect(JSON.parse(sent.data)).toEqual({ bio: 'Revised bio' })
  expect(profile.wishlistPrivacy).toBe('private')
})

it('retains edits made while a profile save is in flight', async () => {
  const normal = adapter.getMockImplementation()!
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  adapter.mockImplementation(async (config) => {
    if (config.url === '/users/me' && config.method === 'put') {
      await pending
      Object.assign(profile, JSON.parse(config.data))
      return response(config, { ...profile })
    }
    return normal(config)
  })
  mount('/settings')
  const bio = await screen.findByLabelText('О себе') as HTMLTextAreaElement
  fireEvent.change(bio, { target: { value: 'First edit' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await waitFor(() => expect(adapter.mock.calls.some(([config]) => config.method === 'put')).toBe(true))
  fireEvent.change(bio, { target: { value: 'Saved bio' } })
  await act(async () => { finish(); await pending })
  await screen.findByText('Профиль обновлён')
  expect(bio.value).toBe('Saved bio')
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await waitFor(() => expect(profile.bio).toBe('Saved bio'))
})

it.each([
  { label: 'profile', status: 503, endpoint: '/users/me', message: 'Не удалось сохранить профиль. Попробуйте ещё раз.' },
  { label: 'password', status: 400, endpoint: '/users/me/password', message: 'Не удалось изменить пароль. Проверьте текущий пароль и повторите попытку.' },
  { label: 'avatar', status: 503, endpoint: '/users/me/avatar', message: 'Не удалось загрузить аватар. Попробуйте ещё раз.' },
])('shows a retryable settings error for $label without clearing inputs', async ({ label, endpoint, message, status }) => {
  const normal = adapter.getMockImplementation()!
  adapter.mockImplementation(async (config) => config.url === endpoint && config.method !== 'get' ? fail(config, status) : normal(config))
  mount('/settings')
  await screen.findByLabelText('Отображаемое имя')
  if (label === 'profile') {
    fireEvent.change(screen.getByLabelText('Отображаемое имя'), { target: { value: 'Keep me' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  } else if (label === 'password') {
    expect((screen.getByLabelText('Новый пароль') as HTMLInputElement).minLength).toBe(8)
    expect((screen.getByLabelText('Новый пароль') as HTMLInputElement).maxLength).toBe(100)
    expect((screen.getByLabelText('Текущий пароль') as HTMLInputElement).required).toBe(true)
    fireEvent.change(screen.getByLabelText('Текущий пароль'), { target: { value: 'Old-password1!' } })
    fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: 'New-password1!' } })
    fireEvent.change(screen.getByLabelText('Подтвердите новый пароль'), { target: { value: 'New-password1!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Изменить пароль' }))
  } else {
    fireEvent.change(screen.getByLabelText('Фото профиля'), { target: { files: [new File(['photo'], 'avatar.jpg', { type: 'image/jpeg' })] } })
  }
  expect((await screen.findByRole('alert')).textContent).toBe(message)
  if (label === 'profile') expect((screen.getByLabelText('Отображаемое имя') as HTMLInputElement).value).toBe('Keep me')
  if (label === 'password') expect((screen.getByLabelText('Новый пароль') as HTMLInputElement).value).toBe('New-password1!')
})

it('recovers the dialog list on manual retry after both initial requests time out', async () => {
  client.setQueryDefaults(['dialogs'], { retry: 1, retryDelay: 0 })
  const normal = adapter.getMockImplementation()!
  let attempts = 0
  adapter.mockImplementation(async config => {
    if (config.url !== '/messages/dialogs') return normal(config)
    attempts++
    if (attempts <= 2) throw new AxiosError('Request timed out', 'ECONNABORTED', config)
    return response(config, [{ user: friend, unreadCount: 0 }])
  })

  mount('/messages')
  expect((await screen.findByRole('alert')).textContent).toBe('Не удалось загрузить диалоги.')
  expect(attempts).toBe(2)
  expect(screen.queryByText('Нет диалогов')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))

  await screen.findByRole('button', { name: /Friend/ })
  expect(attempts).toBe(3)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull()
})

it('resumes the initial dialog request when the network returns', async () => {
  const wasOnline = onlineManager.isOnline()
  onlineManager.setOnline(false)
  try {
    mount('/messages')
    await screen.findByText('Ожидание подключения к сети…')
    expect(adapter.mock.calls.some(([config]) => config.url === '/messages/dialogs')).toBe(false)
    act(() => onlineManager.setOnline(true))
    await screen.findByText('Нет диалогов')
    expect(adapter.mock.calls.filter(([config]) => config.url === '/messages/dialogs')).toHaveLength(1)
  } finally {
    onlineManager.setOnline(wasOnline)
  }
})

it.each([true, false])('keeps the cached dialog list on background failure (empty: %s)', async (empty) => {
  const normal = adapter.getMockImplementation()!
  let attempts = 0
  adapter.mockImplementation(async config => {
    if (config.url !== '/messages/dialogs') return normal(config)
    attempts++
    if (attempts > 1) fail(config)
    return response(config, empty ? [] : [{ user: friend, unreadCount: 0 }])
  })

  mount('/messages')
  const label = empty ? 'Нет диалогов' : 'Friend'
  await screen.findByText(label)
  await act(() => client.invalidateQueries({ queryKey: ['dialogs'] }))

  expect(attempts).toBe(2)
  expect(screen.getByText(label)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('opens a friend from the empty dialog list and returns from their first chat', async () => {
  mount('/messages')
  fireEvent.click(await screen.findByRole('link', { name: 'Выбрать друга' }))
  fireEvent.click(await screen.findByRole('link', { name: 'Написать' }))
  await screen.findByRole('heading', { name: 'Friend' })
  expect(screen.getByRole('textbox', { name: 'Текст сообщения' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'К списку диалогов' }))
  expect(screen.queryByRole('textbox', { name: 'Текст сообщения' })).toBeNull()
  expect(screen.getByText('Нет диалогов')).toBeTruthy()
})

it('starts the first conversation with a selected friend who has no dialog', async () => {
  const normal = adapter.getMockImplementation()!
  adapter.mockImplementation(async (config) => config.url === '/messages/friend' && config.method === 'post'
    ? response(config, { id: 'message', senderId: owner.id, receiverId: friend.id, content: 'Hello', isRead: false, createdAt: '2026-10-30T00:00:00Z' }) : normal(config))
  mount('/messages?user=friend')
  fireEvent.change(await screen.findByPlaceholderText('Написать сообщение...'), { target: { value: 'Hello' } })
  fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))
  await waitFor(() => expect(adapter.mock.calls.some(([c]) => c.url === '/messages/friend' && c.method === 'post')).toBe(true))
  expect(JSON.parse(adapter.mock.calls.find(([c]) => c.url === '/messages/friend' && c.method === 'post')![0].data)).toEqual({ content: 'Hello' })
})

it('keeps recipient drafts isolated while the previous send completes', async () => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  const normal = adapter.getMockImplementation()!
  adapter.mockImplementation(async (config) => {
    if (config.url === '/messages/dialogs') return response(config, [friend, second].map((user) => ({ user, lastMessage: null, unreadCount: 0 })))
    if (config.url === '/messages/friend' && config.method === 'post') { await pending; return response(config, {}) }
    return normal(config)
  })
  mount('/messages?user=friend')
  fireEvent.change(await screen.findByPlaceholderText('Написать сообщение...'), { target: { value: 'For friend only' } })
  fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))
  fireEvent.click(screen.getByRole('button', { name: /Second/ }))
  const input = await screen.findByPlaceholderText('Написать сообщение...') as HTMLInputElement
  expect(input.value).toBe('')
  fireEvent.change(input, { target: { value: 'For second only' } })
  await act(async () => { finish() })
  expect(input.value).toBe('For second only')
  expect(adapter.mock.calls.filter(([c]) => c.method === 'post').map(([c]) => c.url)).toEqual(['/messages/friend'])
})

it('shows only populated request sections and lets the user retry a failed friends list', async () => {
  const normal = adapter.getMockImplementation()!
  let first = true
  adapter.mockImplementation(async config => {
    if (config.url === '/friends' && first) {
      first = false
      fail(config)
    }
    if (config.url === '/friends/requests?type=incoming') return response(config, [{ id: 'pending', from: second }])
    return normal(config)
  })
  mount('/friends')
  await screen.findByText('Не удалось загрузить друзей.')
  await screen.findByRole('button', { name: 'Принять' })
  expect(screen.queryByText('Исходящие заявки')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  expect((await screen.findByRole('link', { name: 'Написать' })).getAttribute('href')).toBe('/messages?user=friend')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('removes an accepted friend by user id and refreshes the list', async () => {
  let removed = false
  const normal = adapter.getMockImplementation()!
  adapter.mockImplementation(async (config) => {
    if (config.url === '/friends/friend' && config.method === 'delete') { removed = true; return response(config, null, 204) }
    if (config.url === '/friends' && removed) return response(config, [])
    return normal(config)
  })
  mount('/friends')
  fireEvent.click(await screen.findByRole('button', { name: 'Удалить' }))
  await screen.findByText('У вас пока нет друзей')
  expect(adapter.mock.calls.filter(([c]) => c.method === 'delete').map(([c]) => c.url)).toEqual(['/friends/friend'])
})

it('renders a public profile without protected unread requests or login redirection', async () => {
  await useAuthStore.getState().clearAuth()
  adapter.mockImplementation(async (config) => {
    if (config.url === '/users/friend') return response(config, { ...profile, ...friend })
    if (config.url === '/wishlist/user/friend') return response(config, [{ id: 'gift', url: 'https://shop.example/gift', name: 'Public gift', imageUrl: null, price: null, currency: 'RUB', source: 'Unknown', sortOrder: 0, createdAt: '2026-10-30T00:00:00Z', isReserved: false, isReservedByMe: false, reservedBy: null }])
    throw new Error(`Protected request: ${config.url}`)
  })
  mount('/profile/friend')
  await screen.findByRole('heading', { name: 'Friend' })
  await waitFor(() => expect(adapter.mock.calls.some(([c]) => c.url === '/wishlist/user/friend')).toBe(true))
  expect(screen.getByTestId('location').textContent).toBe('/profile/friend')
  expect(adapter.mock.calls.map(([c]) => c.url).sort()).toEqual(['/users/friend', '/wishlist/user/friend'])
  expect(screen.queryByRole('button', { name: 'Добавить в друзья' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Зарезервировать' })).toBeNull()
})



it('returns to login and removes credentials after a successful password change', async () => {
  const normal = adapter.getMockImplementation()!
  adapter.mockImplementation(async (config) => config.url === '/users/me/password'
    ? response(config, '', 204) : normal(config))
  mount('/settings')
  await screen.findByLabelText('Текущий пароль')
  fireEvent.change(screen.getByLabelText('Текущий пароль'), { target: { value: 'Old-password1!' } })
  fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: 'New-password1!' } })
  fireEvent.change(screen.getByLabelText('Подтвердите новый пароль'), { target: { value: 'New-password1!' } })
  fireEvent.click(screen.getByRole('button', { name: 'Изменить пароль' }))
  await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/login'))
  expect(useAuthStore.getState()).toMatchObject({ user: null, accessToken: null, refreshToken: null })
  expect(screen.queryByLabelText('Новый пароль')).toBeNull()
  expect(JSON.parse(adapter.mock.calls.find(([c]) => c.url === '/users/me/password')![0].data)).toEqual({
    currentPassword: 'Old-password1!', newPassword: 'New-password1!',
  })
})

it('ignores a completed password request from the previous session', async () => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  adapter.mockImplementation(async (config) => { await pending; return response(config, '', 204) })
  const { result } = renderHook(() => useChangePassword(), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
  let outcome!: Promise<unknown>
  act(() => {
    outcome = result.current.mutateAsync({ currentPassword: 'Old-password1!', newPassword: 'New-password1!' })
      .then(() => null, (error: unknown) => error)
  })
  await waitFor(() => expect(adapter).toHaveBeenCalledTimes(1))
  await act(async () => { await useAuthStore.getState().setAuth({ user: second, accessToken: 'second-access', refreshToken: 'second-refresh', expiresAt: '2026-10-31T00:00:00Z' }) })
  const version = useAuthStore.getState().sessionVersion
  await act(async () => { finish(); await outcome })
  expect(await outcome).toMatchObject({ code: 'ERR_CANCELED' })
  expect(useAuthStore.getState()).toMatchObject({ user: second, accessToken: 'second-access', refreshToken: 'second-refresh', sessionVersion: version })
})

it('opens all public wishlist items from an anonymous profile without protected requests', async () => {
  await useAuthStore.getState().clearAuth()
  const items = Array.from({ length: 4 }, (_, index) => ({
    id: `gift-${index}`, url: `https://shop.example/gift-${index}`, name: `Public gift ${index + 1}`,
    imageUrl: null, price: null, currency: 'RUB', source: 'Unknown', sortOrder: index,
    createdAt: '2026-10-30T00:00:00Z', isReserved: false, isReservedByMe: false, reservedBy: null,
  }))
  adapter.mockImplementation(async (config) => {
    if (config.url === '/users/friend') return response(config, { ...profile, ...friend, wishlistPrivacy: 'public', wishlistItemCount: 4 })
    if (config.url === '/wishlist/user/friend') return response(config, items)
    throw new Error(`Protected request: ${config.url}`)
  })
  mount('/profile/friend')
  await screen.findByRole('heading', { name: 'Public gift 3' })
  expect(screen.queryByRole('heading', { name: 'Public gift 4' })).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: 'Показать все' }))
  await screen.findByRole('heading', { name: 'Public gift 4' })
  expect(screen.getByTestId('location').textContent).toBe('/wishlist/friend')
  expect(screen.getAllByRole('heading', { name: /Public gift/ }).map((heading) => heading.textContent)).toEqual(items.map((item) => item.name))
  expect(new Set(adapter.mock.calls.map(([config]) => config.url))).toEqual(new Set(['/users/friend', '/wishlist/user/friend']))
  expect(screen.queryByRole('button', { name: 'Добавить' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Зарезервировать' })).toBeNull()
})
