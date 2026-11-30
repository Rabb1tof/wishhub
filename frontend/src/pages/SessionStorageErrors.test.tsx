import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { AxiosAdapter } from 'axios'
import api from '@/api/client'
import type { TelegramAuthData } from '@/components/TelegramLoginButton'
import { LoginPage } from './LoginPage'
import { RegisterPage } from './RegisterPage'

vi.mock('@/components/TelegramLoginButton', () => ({
  TelegramLoginButton: ({ onAuth }: { onAuth: (data: TelegramAuthData) => void }) =>
    <button onClick={() => onAuth({ id: 1, first_name: 'User', auth_date: 1, hash: 'test' })}>Telegram</button>,
}))

const originalAdapter = api.defaults.adapter
const storageMessage = 'Не удалось сохранить сессию: хранилище браузера недоступно или заполнено.'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  api.defaults.adapter = originalAdapter
})

it.each([
  { mode: 'password', endpoint: '/auth/login', message: storageMessage },
  { mode: 'Telegram', endpoint: '/auth/telegram', message: storageMessage },
  { mode: 'registration', endpoint: '/auth/register', message: `Аккаунт создан. ${storageMessage} Проверьте доступ к хранилищу и войдите в аккаунт.` },
])('explains a storage failure after a successful $mode response', async ({ mode, endpoint, message }) => {
  vi.stubGlobal('indexedDB', { open() { throw new DOMException('Storage unavailable', 'SecurityError') } })
  const adapter = vi.fn<AxiosAdapter>(async config => {
    const data = config.url === '/auth/providers'
      ? { vk: false, telegramBotUsername: 'test_bot' }
      : { user: { id: 'user', username: 'user', displayName: 'User' }, accessToken: 'access', refreshToken: 'refresh' }
    return { config, data, status: 200, statusText: 'OK', headers: {} }
  })
  api.defaults.adapter = adapter
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><MemoryRouter>
    {mode === 'registration' ? <RegisterPage /> : <LoginPage />}
  </MemoryRouter></QueryClientProvider>)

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

  expect((await screen.findByRole('alert')).textContent).toBe(message)
  expect(adapter.mock.calls.filter(([config]) => config.method === 'post').map(([config]) => config.url)).toEqual([endpoint])
  if (mode === 'registration') expect(screen.getByRole('link', { name: 'Войти' }).getAttribute('href')).toBe('/login')
  client.clear()
})
