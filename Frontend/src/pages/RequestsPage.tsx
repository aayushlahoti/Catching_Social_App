import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../utils/api'
import { getServerUrl } from '../utils/networkHelpers'
import { useSocket } from '../contexts/SocketContext'
import { useAuth } from '../contexts/AuthContext'
import Button from '../components/Button'
import './HomePage.css'

type UserSnap = { id: string; username: string; avatarUrl?: string | null }
type LikedByUser = { userId: string; userName: string; likedAt: string }

function RequestsPage() {
  const navigate = useNavigate()
  const { socket, incomingRequestCount, refreshRequests, notifyRequestSent } = useSocket()
  const { user } = useAuth()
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
      <img
        src={joinUrl(apiBaseUrl, u.avatarUrl)}
        alt={u.username}
        style={{ width: 44, height: 44, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
      />
    ) : (
      <div
        style={{
          width: 44,
          height: 44,
          borderRadius: '50%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'rgba(255,77,106,0.22)',
          border: '1px solid rgba(255,77,106,0.45)',
          color: '#fff',
          fontWeight: 800,
          flexShrink: 0,
        }}
      >
        {u.username?.slice(0, 1).toUpperCase()}
      </div>
    )

  return (
    <div className="home-page">
      <div className="home-container" style={{ textAlign: 'left', alignItems: 'stretch', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 className="home-title" style={{ fontSize: 22, marginBottom: 0 }}>
              Requests
            </h1>
            {incomingRequestCount > 0 && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '3px 9px',
                  borderRadius: 999,
                  background: '#ff1e38',
                  color: '#fff',
                  fontSize: 12,
                  fontWeight: 800,
                  boxShadow: '0 4px 12px rgba(255,30,56,0.5)',
                }}
              >
                ♥ {incomingRequestCount}
              </span>
            )}
          </div>
          <Button
            style={{ background: 'transparent', border: '1px solid rgba(255,255,255,0.35)', color: '#fff' }}
            onClick={() => navigate('/map')}
          >
            Back
          </Button>
        </div>

        <div style={{ marginTop: 6 }}>
          <h2 style={{ color: '#fff', fontSize: 14, opacity: 0.85, margin: '10px 0' }}>
            Incoming ({incoming.length})
          </h2>
          {incoming.length === 0 ? (
            <div style={{ color: 'rgba(255,255,255,0.65)', fontSize: 13 }}>No incoming requests.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {incoming.map((u) => (
                <div
                  key={u.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: 12,
                    borderRadius: 16,
                    background: 'rgba(255,255,255,0.08)',
                    border: '1px solid rgba(255,77,106,0.28)',
                    transition: 'transform 0.15s ease, background 0.15s ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    {avatar(u)}
                    <div
                      style={{
                        color: '#fff',
                        fontWeight: 700,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {u.username}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                    <button
                      disabled={busyId === u.id}
                      onClick={() => accept(u)}
                      style={{
                        padding: '8px 14px',
                        borderRadius: 999,
                        border: 'none',
                        background: '#ff2d55',
                        color: '#fff',
                        cursor: 'pointer',
                        fontWeight: 700,
                      }}
                    >
                      Accept ♥
                    </button>
                    <button
                      disabled={busyId === u.id}
                      onClick={() => decline(u.id)}
                      style={{
                        padding: '8px 12px',
                        borderRadius: 999,
                        border: '1px solid rgba(255,255,255,0.3)',
                        background: 'transparent',
                        color: '#fff',
                        cursor: 'pointer',
                      }}
                    >
                      Decline
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ marginTop: 12 }}>
          <h2 style={{ color: '#fff', fontSize: 14, opacity: 0.85, margin: '10px 0' }}>
            Matches ({matches.length})
          </h2>
          {matches.length === 0 ? (
            <div style={{ color: 'rgba(255,255,255,0.65)', fontSize: 13 }}>No matches yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {matches.map((u) => (
                <div
                  key={u.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: 12,
                    borderRadius: 16,
                    background: 'rgba(255,255,255,0.08)',
                    border: '1px solid rgba(255,255,255,0.14)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    {avatar(u)}
                    <div
                      style={{
                        color: '#fff',
                        fontWeight: 700,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {u.username}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                    <button
                      onClick={() => navigate(`/profile/${u.id}`)}
                      style={{
                        padding: '8px 12px',
                        borderRadius: 999,
                        border: '1px solid rgba(255,255,255,0.3)',
                        background: 'transparent',
                        color: '#fff',
                        cursor: 'pointer',
                      }}
                    >
                      Profile
                    </button>
                    <button
                      onClick={() => navigate(`/chat/${u.id}`, { state: { otherUser: u } })}
                      style={{
                        padding: '8px 14px',
                        borderRadius: 999,
                        border: 'none',
                        background: 'linear-gradient(135deg, #ff4d6a, #ff758f)',
                        color: '#fff',
                        cursor: 'pointer',
                        fontWeight: 700,
                      }}
                    >
                      Chat
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ marginTop: 12 }}>
          <h2 style={{ color: '#fff', fontSize: 14, opacity: 0.85, margin: '10px 0' }}>
            Liked by ({likedBy.length})
          </h2>
          {likedBy.length === 0 ? (
            <div style={{ color: 'rgba(255,255,255,0.65)', fontSize: 13 }}>No likes yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {likedBy.map((u) => (
                <button
                  key={`${u.userId}-${u.likedAt}`}
                  type="button"
                  onClick={() => navigate(`/profile/${u.userId}`)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    width: '100%',
                    padding: 12,
                    borderRadius: 16,
                    textAlign: 'left',
                    background: 'rgba(255,255,255,0.08)',
                    border: '1px solid rgba(255,77,106,0.28)',
                    color: '#fff',
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ color: '#ff4d6a', fontSize: 20 }}>♥</span>
                  <strong>{u.userName || 'Someone'}</strong>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default RequestsPage
