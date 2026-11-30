import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CanceledError, isAxiosError } from 'axios'
import api from './client'
import { useAuthStore, syncAuthFromStorage } from '@/store/auth'
import { signIn } from './signIn'
import { requestNotificationPermission } from '@/utils/notifications'
import { stopConnection } from '@/hooks/useSignalR'
import type { LoginRequest, RegisterRequest } from '@/types/auth'

export function useLogin() {
  return useMutation({ mutationFn: (data: LoginRequest) => signIn('/auth/login', data), onSuccess: requestNotificationPermission })
}

export function useRegister() {
  return useMutation({ mutationFn: (data: RegisterRequest) => signIn('/auth/register', data), onSuccess: requestNotificationPermission })
}

export function useLogout() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const version = useAuthStore.getState().sessionVersion
      try {
        await api.post('/auth/logout')
      } catch (error) {
        if (!isAxiosError(error) || error.response?.status !== 401) throw error
        syncAuthFromStorage()
        const current = useAuthStore.getState()
        // A rejected refresh already expired this login and notified its subscribers.
        if (current.sessionVersion !== version && current.user === null && current.accessToken === null
          && current.refreshToken === null && current.sessionId === null) return
      }
      if (useAuthStore.getState().sessionVersion !== version) throw new CanceledError('Session changed')
      await stopConnection()
      if (useAuthStore.getState().sessionVersion !== version) throw new CanceledError('Session changed')
      if (!await useAuthStore.getState().clearAuth(version)) throw new CanceledError('Session changed')
      queryClient.clear()
    },
  })
}
