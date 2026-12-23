import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TelegramLoginButton } from './TelegramLoginButton'

it('uses the latest callback without reloading the Telegram widget and releases it on unmount', () => {
  const first = vi.fn()
  const next = vi.fn()
  const widget = render(<TelegramLoginButton botUsername="test_bot" onAuth={first} />)
  const script = widget.container.querySelector('script')!
  const callback = script.dataset.onauth!.split('(')[0]
  const user = { id: 1, first_name: 'Guest', auth_date: 1, hash: 'test' }
  try {
    widget.rerender(<TelegramLoginButton botUsername="test_bot" onAuth={next} />)
    expect(widget.container.querySelector('script')).toBe(script)
    Reflect.get(window, callback)(user)
    expect(next).toHaveBeenCalledExactlyOnceWith(user)
    expect(first).not.toHaveBeenCalled()
  } finally {
    widget.unmount()
  }
  expect(Reflect.has(window, callback)).toBe(false)
})
