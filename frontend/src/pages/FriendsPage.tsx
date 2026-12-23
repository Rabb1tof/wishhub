import { Link } from 'react-router-dom'
import { Layout } from '@/components/Layout'
import { UserAvatar } from '@/components/UserAvatar'
import { useFriends, useFriendRequests, useAcceptRequest, useRejectOrCancelRequest, useRemoveFriend } from '@/api/useFriends'
import type { Friendship, FriendRequest } from '@/types/friends'

export function FriendsPage() {
  const friends = useFriends()

  return (
    <Layout>
      <div className="max-w-4xl mx-auto flex flex-col gap-6">
        <h1 className="wh-page-heading">Друзья</h1>
        <Requests type="incoming" />
        <section>
          {friends.isPending ? (
            <p className="wh-muted" role="status">Загрузка…</p>
          ) : friends.isLoadingError ? (
            <div>
              <p role="alert">Не удалось загрузить друзей.</p>
              <button type="button" className="wh-button" onClick={() => void friends.refetch()}>Повторить</button>
            </div>
          ) : friends.data.length === 0 ? (
            <p className="wh-muted">У вас пока нет друзей</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {friends.data.map((friend) => (
                <FriendCard key={friend.id} friend={friend} />
              ))}
            </div>
          )}
        </section>
        <Requests type="outgoing" />
      </div>
    </Layout>
  )
}

function Requests({ type }: { type: 'incoming' | 'outgoing' }) {
  const query = useFriendRequests(type)
  if (!query.isLoadingError && !query.data?.length) return null
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">{type === 'incoming' ? 'Входящие заявки' : 'Исходящие заявки'}</h2>
      {query.isLoadingError && (
        <div>
          <p role="alert">Не удалось загрузить заявки.</p>
          <button type="button" className="wh-button" onClick={() => void query.refetch()}>Повторить</button>
        </div>
      )}
      {query.data?.map(request => <FriendRequestCard key={request.id} request={request} type={type} />)}
    </section>
  )
}

function FriendRequestCard({ request, type }: { request: FriendRequest; type: 'incoming' | 'outgoing' }) {
  const acceptRequest = useAcceptRequest()
  const rejectRequest = useRejectOrCancelRequest()

  return (
    <div className="bg-white rounded-2xl p-4 flex flex-wrap gap-2 items-center justify-between">
      <div className="flex items-center min-w-0">
        <UserAvatar displayName={request.from.displayName} avatarUrl={request.from.avatarUrl} size="md" />
        <div className="ml-3 min-w-0">
          <p className="truncate font-semibold">{request.from.displayName}</p>
          <p className="truncate wh-muted">@{request.from.username}</p>
        </div>
      </div>

      {(acceptRequest.isError || rejectRequest.isError) && <p role="alert">Не удалось изменить заявку. Попробуйте ещё раз.</p>}
      {type === 'incoming' ? (
        <div className="flex flex-wrap gap-1">
          <button
            onClick={() => acceptRequest.mutate(request.id)}
            disabled={acceptRequest.isPending}
            className="wh-button wh-button--primary"
          >
            Принять
          </button>
          <button
            onClick={() => rejectRequest.mutate(request.id)}
            disabled={rejectRequest.isPending}
            className="wh-button wh-button--danger"
          >
            Отклонить
          </button>
        </div>
      ) : (
        <button
          onClick={() => rejectRequest.mutate(request.id)}
          disabled={rejectRequest.isPending}
          className="wh-button"
        >
          Отменить
        </button>
      )}
    </div>
  )
}

function FriendCard({ friend }: { friend: Friendship }) {
  const removeFriend = useRemoveFriend()

  return (
    <div className="bg-white rounded-2xl p-4 flex flex-wrap items-center justify-between gap-2">
      <Link to={`/profile/${friend.user.username}`} className="flex min-w-0 items-center hover:opacity-80">
        <UserAvatar displayName={friend.user.displayName} avatarUrl={friend.user.avatarUrl} size="md" />
        <div className="ml-3 min-w-0">
          <p className="truncate font-semibold">{friend.user.displayName}</p>
          <p className="truncate text-sm wh-muted">@{friend.user.username}</p>
        </div>
      </Link>

      {removeFriend.isError && <p role="alert">Не удалось удалить друга. Попробуйте ещё раз.</p>}
      <div className="flex items-center gap-1">
        <Link to={`/messages?user=${friend.user.id}`} className="wh-button">Написать</Link>
        <button
          onClick={() => removeFriend.mutate(friend.user.id)}
          disabled={removeFriend.isPending}
          className="wh-button wh-button--danger"
        >
          Удалить
        </button>
      </div>
    </div>
  )
}
