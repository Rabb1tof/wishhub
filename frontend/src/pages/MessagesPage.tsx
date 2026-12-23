import { Link, useSearchParams } from 'react-router-dom'
import { Layout } from '@/components/Layout'
import { UserAvatar } from '@/components/UserAvatar'
import { useDialogs } from '@/api/useMessages'
import { useFriends } from '@/api/useFriends'
import { ChatWindow } from '@/components/ChatWindow'
import './messages.css'

const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })
const calendar = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' })

function dialogTime(createdAt: string) {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return ''
  return date.toDateString() === new Date().toDateString() ? clock.format(date) : calendar.format(date)
}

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
      <div className="wh-messages" data-chat-open={!!selectedUser}>
        <section className="wh-dialogs" aria-labelledby="dialogs-title">
          <div className="wh-messages-header">
            <h1 id="dialogs-title">Диалоги</h1>
            <Link to="/friends" className="wh-chat-action" aria-label="Написать другу" title="Написать другу">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 5H6a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-6M16 5l3 3M9 15l4-1L21 6a2.1 2.1 0 0 0-3-3l-8 8z" />
              </svg>
            </Link>
          </div>
          <div className="wh-dialogs-scroll">
            {dialogsQuery.isPending ? (
              <p role="status" className="p-4 wh-muted">
                {dialogsQuery.isPaused ? 'Ожидание подключения к сети…' : 'Загрузка…'}
              </p>
            ) : dialogsQuery.isLoadingError ? (
              <div className="p-4 space-y-2">
                <p role="alert">Не удалось загрузить диалоги.</p>
                <button type="button" className="wh-button" onClick={() => void dialogsQuery.refetch()}>
                  Повторить
                </button>
              </div>
            ) : dialogs?.length === 0 ? (
              <div className="wh-dialogs-empty">
                <p className="wh-muted">Нет диалогов</p>
                <Link to="/friends" className="wh-button">Выбрать друга</Link>
              </div>
            ) : (
              dialogs?.map(({ user, lastMessage, unreadCount }) => (
                <button
                  key={user.id}
                  type="button"
                  className="wh-dialog"
                  aria-current={selectedUserId === user.id ? 'true' : undefined}
                  onClick={() => setSearchParams({ user: user.id })}
                >
                  <span aria-hidden="true"><UserAvatar displayName={user.displayName} avatarUrl={user.avatarUrl} /></span>
                  <span className="wh-dialog-copy">
                    <strong>{user.displayName}</strong>
                    {lastMessage && <span>{lastMessage.content}</span>}
                  </span>
                  <span className="wh-dialog-meta">
                    {lastMessage && <time dateTime={lastMessage.createdAt}>{dialogTime(lastMessage.createdAt)}</time>}
                    {unreadCount > 0 && <span className="wh-unread" aria-label={`Непрочитанных: ${unreadCount}`}>{unreadCount}</span>}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
        <div className="wh-conversation">
          {selectedUser ? (
            <ChatWindow
              key={selectedUser.id}
              userId={selectedUser.id}
              userName={selectedUser.displayName}
              avatarUrl={selectedUser.avatarUrl}
              onBack={() => setSearchParams({}, { replace: true })}
            />
          ) : (
            <div className="wh-chat-prompt">
              <svg width="42" height="42" viewBox="0 0 36 36" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M11 5h14a7 7 0 0 1 7 7v7a7 7 0 0 1-7 7h-9l-9 6v-8a7 7 0 0 1-3-5v-7a7 7 0 0 1 7-7Z" />
                <path d="M12 13h12m-12 5h7" />
              </svg>
              Выберите диалог
            </div>
          )}
        </div>
      </div>
    </Layout>
  )
}
