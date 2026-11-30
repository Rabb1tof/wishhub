import { useSearchParams } from 'react-router-dom'
import { Layout } from '@/components/Layout'
import { UserAvatar } from '@/components/UserAvatar'
import { useDialogs } from '@/api/useMessages'
import { useFriends } from '@/api/useFriends'
import { ChatWindow } from '@/components/ChatWindow'

export function MessagesPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const selectedUserId = searchParams.get('user')
  const dialogsQuery = useDialogs()
  const dialogs = dialogsQuery.data

  const { data: friends } = useFriends()
  const selectedUser = dialogs?.find((d) => d.user.id === selectedUserId)?.user
    ?? friends?.find((friend) => friend.user.id === selectedUserId)?.user

  return (
    <Layout>
      <div className="max-w-6xl mx-auto h-[calc(100vh-200px)]">
        <div className="flex h-full bg-white rounded-lg shadow overflow-hidden">
          {/* Dialogs List */}
          <div className="w-1/3 border-r overflow-y-auto">
            <h2 className="p-4 font-bold border-b">Диалоги</h2>
            {dialogsQuery.isPending ? (
              <p role="status" className="p-4 text-gray-600">
                {dialogsQuery.isPaused ? 'Ожидание подключения к сети…' : 'Загрузка…'}
              </p>
            ) : dialogsQuery.isLoadingError ? (
              <div className="space-y-2 p-4">
                <p role="alert">Не удалось загрузить диалоги.</p>
                <button type="button" className="wh-button wh-button--quiet" onClick={() => void dialogsQuery.refetch()}>
                  Повторить
                </button>
              </div>
            ) : dialogs?.length === 0 ? (
              <p className="p-4 text-gray-500">Нет диалогов</p>
            ) : (
              <div>
                {dialogs?.map((dialog) => (
                  <button
                    key={dialog.user.id}
                    onClick={() => setSearchParams({ user: dialog.user.id })}
                    className={`w-full p-4 text-left hover:bg-gray-50 border-b ${
                      selectedUserId === dialog.user.id ? 'bg-blue-50' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center">
                        <UserAvatar displayName={dialog.user.displayName} avatarUrl={dialog.user.avatarUrl} size="md" />
                        <div className="ml-3">
                          <p className="font-semibold">{dialog.user.displayName}</p>
                          {dialog.lastMessage && (
                            <p className="text-sm text-gray-500 truncate max-w-[150px]">
                              {dialog.lastMessage.content}
                            </p>
                          )}
                        </div>
                      </div>
                      {dialog.unreadCount > 0 && (
                        <span className="px-2 py-1 bg-blue-600 text-white text-xs rounded-full">
                          {dialog.unreadCount}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Chat Window */}
          <div className="w-2/3 flex flex-col">
            {selectedUserId && selectedUser ? (
              <ChatWindow key={selectedUserId} userId={selectedUserId} userName={selectedUser.displayName} />
            ) : (
              <div className="flex-1 flex items-center justify-center text-gray-500">
                Выберите диалог
              </div>
            )}
          </div>
        </div>
      </div>
    </Layout>
  )
}
