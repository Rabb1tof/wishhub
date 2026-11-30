import api, { SignInSupersededError, type SignInEndpoint } from './client'
import { mapAuthResponseFromApi, useAuthStore } from '@/store/auth'
import type { AuthResponseRaw } from '@/types/auth'

export async function signIn(endpoint: SignInEndpoint, data: object) {
  const version = useAuthStore.getState().sessionVersion
  const response = await api.post<AuthResponseRaw>(endpoint, data)
  const auth = mapAuthResponseFromApi(response.data)
  if (!await useAuthStore.getState().setAuth(auth, version)) throw new SignInSupersededError()
  return auth
}
