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
  profession?: string | null
  coords: Coordinates
  distanceKm?: number
  updatedAt?: number
  isOnline?: boolean
}

export interface ChatMessage {
  id: string
  senderId: string
  receiverId: string
  message: string
  timestamp: string
  status?: string
}

interface SocketContextType {
  socket: Socket | null
  connected: boolean
  nearbyUsers: NearbyUser[]
  radiusKm: number
  notifications: any[]
  connectionError: string | null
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
  const [notifications, setNotifications] = useState<any[]>([])
  const [connectionError, setConnectionError] = useState<string | null>(null)

  const coordsRef = useRef<Coordinates | null>(null)
  const userIdRef = useRef<string | null>(null)

  useEffect(() => {
    coordsRef.current = currentCoords
  }, [currentCoords])

  useEffect(() => {
    userIdRef.current = user?.id ? String(user.id) : null
  }, [user?.id])

  const socketUrl = useMemo(() => {
    return getSocketUrl(8000) || window.location.origin
  }, [])

  const applyNearbyUsers = useCallback((users: unknown) => {
    setNearbyUsers(normalizeNearbyUsers(users, userIdRef.current))
  }, [])

  // Establish authenticated Socket.IO connection
  useEffect(() => {
    if (!accessToken) {
      setSocket(null)
      setConnected(false)
      setNearbyUsers([])
      setConnectionError(null)
      return
    }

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

    setSocket(newSocket)

    newSocket.on('connect', () => {
      setConnected(true)
      setConnectionError(null)
      newSocket.emit('join-map')

      // Immediately share latest coordinates on connect/reconnect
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

    newSocket.on('request_received', (payload: any) => {
      setNotifications((prev) => [...prev, { type: 'request_received', ...payload }])
    })

    newSocket.on('request_accepted', (payload: any) => {
      setNotifications((prev) => [...prev, { type: 'request_accepted', ...payload }])
    })

    newSocket.on('chat_deleted', (payload: any) => {
      setNotifications((prev) => [...prev, { type: 'chat_deleted', ...payload }])
    })

    newSocket.on('notification', (notification: any) => {
      setNotifications((prev) => [...prev, notification])
    })

    return () => {
      newSocket.disconnect()
      setSocket(null)
      setConnected(false)
      setNearbyUsers([])
      setNotifications([])
      setConnectionError(null)
    }
  }, [accessToken, socketUrl, applyNearbyUsers])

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
  }

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>
}

export function useSocket() {
  const ctx = useContext(SocketContext)
  if (!ctx) {
    throw new Error('useSocket must be used within a SocketProvider')
  }
  return ctx
}
