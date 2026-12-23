import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryProvider } from '@/providers/QueryProvider'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CanceledError } from 'axios'
import type { AxiosAdapter } from 'axios'
import api from '@/api/client'
import { syncAuthFromStorage, useAuthStore } from '@/store/auth'
import type { TelegramAuthData } from '@/components/TelegramLoginButton'
import { LoginPage } from './LoginPage'
import { RegisterPage } from './RegisterPage'

vi.mock('@/components/TelegramLoginButton', () => ({
  TelegramLoginButton: ({ onAuth }: { onAuth: (data: TelegramAuthData) => void }) =>
    <button onClick={() => onAuth({ id: 1, first_name: 'User', auth_date: 1, hash: 'test' })}>Telegram</button>,
}))

const originalAdapter = api.defaults.adapter
const storageMessage = 'Не удалось сохранить сессию: хранилище браузера недоступно или заполнено.'
const supersededMessage = 'Сессия изменилась в другой вкладке. Чтобы использовать этот аккаунт, повторите вход.'
const modes = [
  { mode: 'password', endpoint: '/auth/login' },
  { mode: 'Telegram', endpoint: '/auth/telegram' },
  { mode: 'registration', endpoint: '/auth/register' },
] as const
let adapter: ReturnType<typeof vi.fn<AxiosAdapter>>

beforeEach(() => {
  adapter = vi.fn<AxiosAdapter>(async config => {
    const data = config.url === '/auth/providers'
      ? { vk: false, telegramBotUsername: 'test_bot' }
      : { user: { id: 'user', username: 'user', displayName: 'User' }, accessToken: 'access', refreshToken: 'refresh' }
    return { config, data, status: 200, statusText: 'OK', headers: {} }
  })
  api.defaults.adapter = adapter
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  syncAuthFromStorage()
  vi.unstubAllGlobals()
  api.defaults.adapter = originalAdapter
})

async function submitForm(mode: typeof modes[number]['mode']) {
  render(<QueryProvider><MemoryRouter>
    {mode === 'registration' ? <RegisterPage /> : <LoginPage />}
  </MemoryRouter></QueryProvider>)

  if (mode === 'Telegram') {
    fireEvent.click(await screen.findByRole('button', { name: 'Telegram' }))
  } else {
    fireEvent.change(screen.getByLabelText(/Имя пользователя/), { target: { value: 'user' } })
    fireEvent.change(screen.getByLabelText(/^Пароль/), { target: { value: 'example-password' } })
    if (mode === 'registration') {
      fireEvent.change(screen.getByLabelText(/Email/), { target: { value: 'user@example.test' } })
      fireEvent.change(screen.getByLabelText(/Отображаемое имя/), { target: { value: 'User' } })
      fireEvent.change(screen.getByLabelText(/Подтвердите пароль/), { target: { value: 'example-password' } })
    }
    fireEvent.click(screen.getByRole('button', { name: mode === 'registration' ? 'Зарегистрироваться' : 'Войти' }))
  }
}

it.each(modes)('explains a storage failure after a successful $mode response', async ({ mode, endpoint }) => {
  vi.stubGlobal('indexedDB', { open() { throw new DOMException('Storage unavailable', 'SecurityError') } })
  await submitForm(mode)
  const message = mode === 'registration'
    ? `Аккаунт создан. ${storageMessage} Проверьте доступ к хранилищу и войдите в аккаунт.`
    : storageMessage
  expect((await screen.findByRole('alert')).textContent).toBe(message)
  expect(adapter.mock.calls.filter(([config]) => config.method === 'post').map(([config]) => config.url)).toEqual([endpoint])
  if (mode === 'registration') expect(screen.getByRole('link', { name: 'Войти' }).getAttribute('href')).toBe('/login')
})

function publishPeerLogin() {
  localStorage.setItem('wishhub-auth', JSON.stringify({ version: 0, state: {
    user: { id: 'peer', username: 'peer', displayName: 'Peer' }, sessionId: 'peer-session',
    accessToken: 'peer-access', refreshToken: 'peer-refresh',
  } }))
}

it.each(modes)('preserves the peer session and explains a superseded successful $mode response', async ({ mode, endpoint }) => {
  // Publish a peer login after the accepted HTTP response, just before this form commits its session.
  const interceptor = api.interceptors.response.use(response => {
    if (response.config.url === endpoint) publishPeerLogin()
    return response
  })
  try {
    await submitForm(mode)
    const message = mode === 'registration' ? `Аккаунт создан. ${supersededMessage}` : supersededMessage
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(useAuthStore.getState().user?.id).toBe('peer')
    expect(adapter.mock.calls.filter(([config]) => config.method === 'post')).toHaveLength(1)
  } finally {
    api.interceptors.response.eject(interceptor)
  }
})

it('confirms registration when the response interceptor first observes the peer login', async () => {
  adapter.mockImplementationOnce(async config => {
    publishPeerLogin()
    return { config, data: {}, status: 200, statusText: 'OK', headers: {} }
  })
  await submitForm('registration')
  expect((await screen.findByRole('alert')).textContent).toBe(`Аккаунт создан. ${supersededMessage}`)
  expect(useAuthStore.getState().user?.id).toBe('peer')
})

it('does not confirm account creation when the registration request was canceled', async () => {
  adapter.mockRejectedValue(new CanceledError('Session changed'))
  await submitForm('registration')
  expect((await screen.findByRole('alert')).textContent).toBe('Не удалось подтвердить регистрацию. Попробуйте войти с указанными данными.')
  expect(useAuthStore.getState().user).toBeNull()
})
