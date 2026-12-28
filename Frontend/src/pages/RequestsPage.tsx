/// <reference path="../styles.d.ts" />
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../utils/api'
import { getServerUrl } from '../utils/networkHelpers'
import { useSocket } from '../contexts/SocketContext'
import './RequestsPage.css'

type UserSnap = { id: string; username: string; avatarUrl?: string | null }
type LikedByUser = { userId: string; userName: string; likedAt: string }

function RequestsPage() {
  const navigate = useNavigate()
  const { socket, incomingRequestCount, refreshRequests, notifyRequestSent } = useSocket()
  const [incoming, setIncoming] = useState<UserSnap[]>([])
  const [matches, setMatches] = useState<UserSnap[]>([])
  const [likedBy, setLikedBy] = useState<LikedByUser[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const apiBaseUrl = getServerUrl()

  const joinUrl = (base: string, p: string) => {
    const normalizedPath = p.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!base) return `/${normalizedPath}`
    const b = base.replace(/\/+$/, '')
    return `${b}/${normalizedPath}`
  }

  const load = useCallback(async () => {
    const [inRes, mRes, likesRes] = await Promise.all([
      api.authenticatedRequest<{ requests: UserSnap[] }>('/api/requests/incoming'),
      api.authenticatedRequest<{ matches: UserSnap[] }>('/api/requests/matches'),
      api.authenticatedRequest<{ likedBy: LikedByUser[] }>('/api/requests/liked-by'),
    ])
    if (inRes.success) setIncoming(inRes.data?.requests ?? [])
    if (mRes.success) setMatches(mRes.data?.matches ?? [])
    if (likesRes.success) setLikedBy(likesRes.data?.likedBy ?? [])
    refreshRequests()
  }, [refreshRequests])

  useEffect(() => {
    load()
  }, [load])

  // Keep incoming requests and matches live without manual refresh
  useEffect(() => {
    if (!socket) return
    const onUpdate = () => {
      load()
    }
    socket.on('request_received', onUpdate)
    socket.on('request_accepted', onUpdate)
    socket.on('request_count_updated', onUpdate)
    return () => {
      socket.off('request_received', onUpdate)
      socket.off('request_accepted', onUpdate)
      socket.off('request_count_updated', onUpdate)
    }
  }, [socket, load])

  const accept = async (u: UserSnap) => {
    setBusyId(u.id)
    // Optimistically move from incoming to matches for instant feel
    setIncoming((prev) => prev.filter((item) => item.id !== u.id))
    setMatches((prev) => (prev.some((m) => m.id === u.id) ? prev : [u, ...prev]))
    try {
      const res = await api.authenticatedRequest('/api/requests/accept', {
        method: 'POST',
        body: JSON.stringify({ fromUserId: u.id }),
      })
      if (res.success) {
        notifyRequestSent(`Matched with ${u.username}!`, true)
      } else {
        await load()
      }
      refreshRequests()
    } finally {
      setBusyId(null)
    }
  }

  const decline = async (fromUserId: string) => {
    setBusyId(fromUserId)
    setIncoming((prev) => prev.filter((item) => item.id !== fromUserId))
    try {
      await api.authenticatedRequest('/api/requests/decline', {
        method: 'POST',
        body: JSON.stringify({ fromUserId }),
      })
      refreshRequests()
    } finally {
      setBusyId(null)
    }
  }

  const avatar = (u: UserSnap) =>
    u.avatarUrl ? (
      <img className="requests-avatar" src={joinUrl(apiBaseUrl, u.avatarUrl)} alt={u.username} />
    ) : (
      <div className="requests-avatar requests-avatar--fallback">
        {u.username?.slice(0, 1).toUpperCase()}
      </div>
    )

  return (
    <div className="requests-page">
      <main className="requests-shell">
        <button className="requests-back" type="button" onClick={() => navigate('/map')}>
          <span aria-hidden="true">←</span>
          <span>Back to map</span>
        </button>

        <header className="requests-header">
          <div>
            <p className="requests-eyebrow">YOUR CONNECTIONS</p>
            <h1>Requests</h1>
            <p className="requests-intro">Keep up with new people and conversations.</p>
          </div>
          {incomingRequestCount > 0 && (
            <div className="requests-count" aria-label={`${incomingRequestCount} new requests`}>
              <span aria-hidden="true">♥</span> {incomingRequestCount} new
            </div>
          )}
        </header>

        <div className="requests-grid">
          <section className="requests-section requests-section--incoming">
            <div className="requests-section-heading">
              <div>
                <h2>Incoming</h2>
                <p>People hoping to connect with you</p>
              </div>
              <span className="requests-total">{incoming.length}</span>
            </div>
            {incoming.length === 0 ? (
              <div className="requests-empty"><span aria-hidden="true">✦</span><p>No incoming requests right now.</p></div>
            ) : (
              <div className="requests-list">
                {incoming.map((u) => (
                  <article className="requests-person" key={u.id}>
                    <div className="requests-person-info">{avatar(u)}<strong>{u.username}</strong></div>
                    <div className="requests-actions">
                      <button className="requests-button requests-button--primary" disabled={busyId === u.id} onClick={() => accept(u)}>Accept ♥</button>
                      <button className="requests-button requests-button--quiet" disabled={busyId === u.id} onClick={() => decline(u.id)}>Decline</button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="requests-section">
            <div className="requests-section-heading">
              <div><h2>Matches</h2><p>Your mutual connections</p></div>
              <span className="requests-total">{matches.length}</span>
            </div>
            {matches.length === 0 ? (
              <div className="requests-empty"><span aria-hidden="true">♡</span><p>Your matches will show up here.</p></div>
            ) : (
              <div className="requests-list">
                {matches.map((u) => (
                  <article className="requests-person" key={u.id}>
                    <div className="requests-person-info">{avatar(u)}<strong>{u.username}</strong></div>
                    <div className="requests-actions">
                      <button className="requests-button requests-button--quiet" onClick={() => navigate(`/profile/${u.id}`)}>Profile</button>
                      <button className="requests-button requests-button--primary" onClick={() => navigate(`/chat/${u.id}`, { state: { otherUser: u } })}>Chat</button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="requests-section requests-section--liked">
            <div className="requests-section-heading">
              <div><h2>Liked by</h2><p>People who have liked your profile</p></div>
              <span className="requests-total">{likedBy.length}</span>
            </div>
            {likedBy.length === 0 ? (
              <div className="requests-empty"><span aria-hidden="true">♥</span><p>No likes yet. Check back soon.</p></div>
            ) : (
              <div className="requests-list">
                {likedBy.map((u) => (
                  <button className="requests-person requests-person--liked" key={`${u.userId}-${u.likedAt}`} type="button" onClick={() => navigate(`/profile/${u.userId}`)}>
                    <span className="requests-like-icon" aria-hidden="true">♥</span>
                    <strong>{u.userName || 'Someone'}</strong>
                    <span className="requests-view-profile">View profile <span aria-hidden="true">→</span></span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  )
}

export default RequestsPage
