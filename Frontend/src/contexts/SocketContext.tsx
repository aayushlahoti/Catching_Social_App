import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { io, type Socket } from 'socket.io-client'
import { useAuth } from './AuthContext'
import { useLocation, type Coordinates } from './LocationContext'
import { getSocketUrl } from '../utils/networkHelpers'
import { api } from '../utils/api'

export const NEARBY_RADIUS_KM = 3

export interface NearbyUser {
  id: string
  name: string
  avatarUrl?: string | null
  status?: string | null
  age?: number | null
  gender?: string | null
  coords: Coordinates
  distanceKm?: number
  updatedAt?: number
  isOnline?: boolean
}

export interface RequestUserSnap {
  id: string
  username: string
  avatarUrl?: string | null
}

export interface IncomingRequestAlert {
  popKey: number
  from: RequestUserSnap
  pendingCount: number
  timestamp: number
}

export interface MatchAlert {
  popKey: number
  user: RequestUserSnap
  timestamp: number
}

export interface SentToast {
  popKey: number
  message: string
  isMatch?: boolean
}

export interface ChatMessage {
  id: string | number
  clientTempId?: string | null
  roomId?: string
  senderId: string
  receiverId: string
  message: string
  timestamp: string
  status?: 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | string
}

interface SocketNotification {
  type: string
  [key: string]: unknown
}

interface RequestReceivedPayload {
  from?: RequestUserSnap
  fromUserId?: string
  pendingCount?: number
  timestamp?: number
  [key: string]: unknown
}

interface RequestAcceptedPayload {
  pendingCount?: number
  byUser?: RequestUserSnap
  byUserId?: string
  timestamp?: number
  [key: string]: unknown
}

interface ChatDeletedPayload {
  roomId?: string
  [key: string]: unknown
}

export interface LikeAlert {
  popKey: number
  from: { userId: string; userName: string }
  message: string
  timestamp: number
}

interface SocketContextType {
  socket: Socket | null
  connected: boolean
  nearbyUsers: NearbyUser[]
  radiusKm: number
  notifications: SocketNotification[]
  connectionError: string | null
  incomingRequestCount: number
  sentRequestIds: string[]
  latestRequestAlert: IncomingRequestAlert | null
  latestMatchAlert: MatchAlert | null
  latestLikeAlert: LikeAlert | null
  latestSentToast: SentToast | null
  refreshRequests: () => Promise<void>
  markRequestSent: (userId: string) => void
  notifyRequestSent: (message: string, isMatch?: boolean) => void
  dismissRequestAlert: () => void
  dismissMatchAlert: () => void
  dismissLikeAlert: () => void
  dismissSentToast: () => void
}

const SocketContext = createContext<SocketContextType | undefined>(undefined)

function isValidCoords(coords?: Coordinates | null): coords is Coordinates {
  return (
    !!coords &&
    typeof coords.lat === 'number' &&
    Number.isFinite(coords.lat) &&
    typeof coords.lng === 'number' &&
    Number.isFinite(coords.lng) &&
    coords.lat >= -90 &&
    coords.lat <= 90 &&
    coords.lng >= -180 &&
    coords.lng <= 180
  )
}

function normalizeNearbyUsers(users: unknown, selfId?: string | null): NearbyUser[] {
  if (!Array.isArray(users)) return []

  const deduped = new Map<string, NearbyUser>()
  const myId = selfId ? String(selfId) : null

  for (const raw of users) {
    if (!raw || typeof raw !== 'object') continue
    const u = raw as NearbyUser
    const id = u.id ? String(u.id) : ''
    if (!id || (myId && id === myId)) continue
    if (!isValidCoords(u.coords)) continue
    if (typeof u.distanceKm === 'number' && u.distanceKm > NEARBY_RADIUS_KM + 0.001) continue

    deduped.set(id, {
      ...u,
      id,
      name: u.name || 'User',
    })
  }

  return Array.from(deduped.values()).sort(
    (a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity)
  )
}

export function SocketProvider({ children }: { children: ReactNode }) {
  const { accessToken, user } = useAuth()
  const { currentCoords } = useLocation()
  const [socket, setSocket] = useState<Socket | null>(null)
  const [connected, setConnected] = useState(false)
  const [nearbyUsers, setNearbyUsers] = useState<NearbyUser[]>([])
  const [notifications, setNotifications] = useState<SocketNotification[]>([])
  const [connectionError, setConnectionError] = useState<string | null>(null)

  const [incomingRequestCount, setIncomingRequestCount] = useState(0)
  const [sentRequestIds, setSentRequestIds] = useState<string[]>([])
  const [latestRequestAlert, setLatestRequestAlert] = useState<IncomingRequestAlert | null>(null)
  const [latestMatchAlert, setLatestMatchAlert] = useState<MatchAlert | null>(null)
  const [latestSentToast, setLatestSentToast] = useState<SentToast | null>(null)
  const [latestLikeAlert, setLatestLikeAlert] = useState<LikeAlert | null>(null)

  const coordsRef = useRef<Coordinates | null>(null)
  const userIdRef = useRef<string | null>(null)
  const popCounterRef = useRef(0)

  useEffect(() => {
    coordsRef.current = currentCoords
  }, [currentCoords])

  useEffect(() => {
    userIdRef.current = user?.id ? String(user.id) : null
  }, [user?.id])

  const socketUrl = useMemo(() => {
    return getSocketUrl() || window.location.origin
  }, [])

  const applyNearbyUsers = useCallback((users: unknown) => {
    setNearbyUsers(normalizeNearbyUsers(users, userIdRef.current))
  }, [])

  const refreshRequests = useCallback(async () => {
    if (!accessToken) return
    try {
      const [inRes, outRes] = await Promise.all([
        api.authenticatedRequest<{ requests?: RequestUserSnap[]; count?: number }>(
          '/api/requests/incoming'
        ),
        api.authenticatedRequest<{ userIds?: string[] }>('/api/requests/outgoing'),
      ])

      if (inRes.success) {
        const count =
          typeof inRes.data?.count === 'number'
            ? inRes.data.count
            : inRes.data?.requests?.length ?? 0
        setIncomingRequestCount(count)
      }
      if (outRes.success && Array.isArray(outRes.data?.userIds)) {
        setSentRequestIds(outRes.data.userIds.map(String))
      }
    } catch {
      // ignore transient network errors
    }
  }, [accessToken])

  const markRequestSent = useCallback((targetUserId: string) => {
    const id = String(targetUserId)
    setSentRequestIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
  }, [])

  const notifyRequestSent = useCallback((message: string, isMatch = false) => {
    popCounterRef.current += 1
    setLatestSentToast({
      popKey: popCounterRef.current,
      message,
      isMatch,
    })
  }, [])

  const dismissRequestAlert = useCallback(() => setLatestRequestAlert(null), [])
  const dismissMatchAlert = useCallback(() => setLatestMatchAlert(null), [])
  const dismissSentToast = useCallback(() => setLatestSentToast(null), [])
  const dismissLikeAlert = useCallback(() => {
    setLatestLikeAlert(null)
  }, [])

  // Auto-dismiss alerts cleanly
  useEffect(() => {
    if (!latestRequestAlert) return
    const timer = window.setTimeout(() => setLatestRequestAlert(null), 6000)
    return () => window.clearTimeout(timer)
  }, [latestRequestAlert])

  useEffect(() => {
    if (!latestMatchAlert) return
    const timer = window.setTimeout(() => setLatestMatchAlert(null), 7000)
    return () => window.clearTimeout(timer)
  }, [latestMatchAlert])

  useEffect(() => {
    if (!latestSentToast) return
    const timer = window.setTimeout(() => setLatestSentToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [latestSentToast])

  useEffect(() => {
    if (!latestLikeAlert) return
    const timer = window.setTimeout(() => setLatestLikeAlert(null), 7000)
    return () => window.clearTimeout(timer)
  }, [latestLikeAlert])

  // Establish authenticated Socket.IO connection
  useEffect(() => {
    if (!accessToken) return

    const newSocket = io(socketUrl, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      auth: {
        token: accessToken,
      },
    })

    // Keep the externally created socket in context for consumers.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSocket(newSocket)

    newSocket.on('connect', () => {
      setConnected(true)
      setConnectionError(null)
      newSocket.emit('join-map')
      refreshRequests()

      if (isValidCoords(coordsRef.current)) {
        newSocket.emit('send-location', {
          latitude: coordsRef.current.lat,
          longitude: coordsRef.current.lng,
          radiusKm: NEARBY_RADIUS_KM,
        })
      }
    })

    newSocket.on('connect_error', (err) => {
      console.error('Socket connection error:', err.message)
      setConnected(false)
      setConnectionError(err.message)
    })

    newSocket.on('disconnect', () => {
      setConnected(false)
    })

    newSocket.on('nearby-users', (users: NearbyUser[]) => {
      applyNearbyUsers(users)
    })

    newSocket.on('user-offline', ({ userId }: { userId: string }) => {
      const offlineId = String(userId)
      setNearbyUsers((prev) => prev.filter((u) => String(u.id) !== offlineId))
    })

    newSocket.on('request_received', (payload: RequestReceivedPayload) => {
      setNotifications((prev) => [...prev, { type: 'request_received', ...payload }])
      popCounterRef.current += 1
      const fromUser: RequestUserSnap = payload?.from || {
        id: String(payload?.fromUserId || ''),
        username: 'Someone',
        avatarUrl: null,
      }
      setIncomingRequestCount((prev) => {
        const next =
          typeof payload?.pendingCount === 'number' ? payload.pendingCount : prev + 1
        setLatestRequestAlert({
          popKey: popCounterRef.current,
          from: fromUser,
          pendingCount: next,
          timestamp: payload?.timestamp || Date.now(),
        })
        return next
      })
    })

    newSocket.on('request_count_updated', (payload: { pendingCount?: number }) => {
      if (typeof payload?.pendingCount === 'number') {
        setIncomingRequestCount(Math.max(0, payload.pendingCount))
      }
    })

    newSocket.on('request_accepted', (payload: RequestAcceptedPayload) => {
      setNotifications((prev) => [...prev, { type: 'request_accepted', ...payload }])
      if (typeof payload?.pendingCount === 'number') {
        setIncomingRequestCount(Math.max(0, payload.pendingCount))
      }
      const matchedId = String(payload?.byUser?.id || payload?.byUserId || '')
      if (matchedId) {
        setSentRequestIds((prev) => prev.filter((id) => id !== matchedId))
        popCounterRef.current += 1
        setLatestMatchAlert({
          popKey: popCounterRef.current,
          user: payload?.byUser || { id: matchedId, username: 'Match', avatarUrl: null },
          timestamp: payload?.timestamp || Date.now(),
        })
      }
    })

    newSocket.on('chat_deleted', (payload: ChatDeletedPayload) => {
      setNotifications((prev) => [...prev, { type: 'chat_deleted', ...payload }])
    })

    newSocket.on('notification', (notification: unknown) => {
      const payload = notification && typeof notification === 'object'
        ? notification as Record<string, unknown>
        : { value: notification }
      setNotifications((prev) => [...prev, { type: 'notification', ...payload }])
    })

    newSocket.on('like_notification', (payload: { from?: { userId?: string; userName?: string }; message?: string; timestamp?: string }) => {
      popCounterRef.current += 1
      setLatestLikeAlert({
        popKey: popCounterRef.current,
        from: {
          userId: String(payload?.from?.userId || ''),
          userName: payload?.from?.userName || 'Someone',
        },
        message: payload?.message || 'Someone liked your profile',
        timestamp: payload?.timestamp ? Date.parse(payload.timestamp) || Date.now() : Date.now(),
      })
      setNotifications((prev) => [...prev, { type: 'like', ...payload }])
    })

    return () => {
      newSocket.disconnect()
      setSocket(null)
      setConnected(false)
      setNearbyUsers([])
      setNotifications([])
      setConnectionError(null)
      setIncomingRequestCount(0)
      setSentRequestIds([])
      setLatestRequestAlert(null)
      setLatestMatchAlert(null)
      setLatestSentToast(null)
      setLatestLikeAlert(null)
    }
  }, [accessToken, socketUrl, applyNearbyUsers, refreshRequests])

  // Send live location updates over Socket.IO when connected
  useEffect(() => {
    if (!socket || !connected || !isValidCoords(currentCoords)) return

    const sendNow = () => {
      socket.emit('send-location', {
        latitude: currentCoords.lat,
        longitude: currentCoords.lng,
        radiusKm: NEARBY_RADIUS_KM,
      })
    }

    sendNow()
    const interval = window.setInterval(sendNow, 5000)

    return () => {
      window.clearInterval(interval)
    }
  }, [socket, connected, currentCoords])

  // REST API fallback sync when socket is temporarily disconnected/reconnecting
  useEffect(() => {
    if (!accessToken || connected || !isValidCoords(currentCoords)) return

    let cancelled = false

    const syncViaRest = async () => {
      try {
        const res = await api.authenticatedRequest<{ nearbyUsers?: NearbyUser[] }>(
          '/api/location/update-location',
          {
            method: 'POST',
            body: JSON.stringify({
              latitude: currentCoords.lat,
              longitude: currentCoords.lng,
              radiusKm: NEARBY_RADIUS_KM,
            }),
          }
        )
        if (!cancelled && res.success && res.data?.nearbyUsers) {
          applyNearbyUsers(res.data.nearbyUsers)
        }
      } catch (err) {
        console.error('REST location sync failed:', err)
      }
    }

    syncViaRest()
    const interval = window.setInterval(syncViaRest, 5000)

    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [accessToken, connected, currentCoords, applyNearbyUsers])

  const value: SocketContextType = {
    socket,
    connected,
    nearbyUsers,
    radiusKm: NEARBY_RADIUS_KM,
    notifications,
    connectionError,
    incomingRequestCount,
    sentRequestIds,
    latestRequestAlert,
    latestMatchAlert,
    latestLikeAlert,
    latestSentToast,
    refreshRequests,
    markRequestSent,
    notifyRequestSent,
    dismissRequestAlert,
    dismissMatchAlert,
    dismissLikeAlert,
    dismissSentToast,
  }

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useSocket() {
  const ctx = useContext(SocketContext)
  if (!ctx) {
    throw new Error('useSocket must be used within a SocketProvider')
  }
  return ctx
}
