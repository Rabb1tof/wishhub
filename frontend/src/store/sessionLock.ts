const storeName = 'session'

function openLockDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('wishhub-session-lock', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => {
      // The open request may still succeed after the caller has received the error.
      request.onsuccess = () => request.result.close()
      reject(new Error('Другая вкладка блокирует хранилище сессии.'))
    }
  })
}

// IndexedDB serializes readwrite transactions for this store across tabs, including on HTTP.
// Keep the operation synchronous: exclusivity only lasts inside the request callback.
export async function withSessionLock<T>(operation: () => T): Promise<T> {
  const db = await openLockDatabase()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite')
      transaction.onabort = () => reject(transaction.error ?? new DOMException('Session lock aborted', 'AbortError'))
      // A transaction can be queued when created. Its first request runs only after it owns the store.
      transaction.objectStore(storeName).get(0).onsuccess = () => {
        try {
          resolve(operation())
        } catch (error) {
          reject(error)
        }
      }
    })
  } finally {
    db.close()
  }
}
