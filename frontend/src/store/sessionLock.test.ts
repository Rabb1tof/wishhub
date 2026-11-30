import { afterEach, expect, it, vi } from 'vitest'
import { withSessionLock } from './sessionLock'

afterEach(() => vi.restoreAllMocks())

it('waits for the other connection to release the session store', async () => {
  await withSessionLock(() => {})
  const open = indexedDB.open('wishhub-session-lock')
  const peer = await new Promise<IDBDatabase>((resolve, reject) => {
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  const read = peer.transaction('session', 'readonly')
  let release = false
  const holdRead = () => {
    if (!release) read.objectStore('session').get(0).onsuccess = holdRead
  }
  holdRead()
  const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')
  const operation = vi.fn(() => 'signed in')
  const pending = withSessionLock(operation)
  try {
    await vi.waitFor(() => expect(transaction).toHaveBeenCalledWith('session', 'readwrite'))
    expect(operation).not.toHaveBeenCalled()
  } finally {
    release = true
    peer.close()
  }
  await expect(pending).resolves.toBe('signed in')
  expect(operation).toHaveBeenCalledOnce()
})

it('propagates callback errors and lets the next session change proceed', async () => {
  const failure = new Error('storage full')
  await expect(withSessionLock(() => { throw failure })).rejects.toBe(failure)
  await expect(withSessionLock(() => 'next session')).resolves.toBe('next session')
})

it('skips the session change if IndexedDB access is denied', async () => {
  const denied = new DOMException('Storage denied', 'SecurityError')
  vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw denied })
  const operation = vi.fn()
  await expect(withSessionLock(operation)).rejects.toBe(denied)
  expect(operation).not.toHaveBeenCalled()
})
