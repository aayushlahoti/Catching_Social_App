import { MapContainer, TileLayer, Circle, Marker, Popup, useMap } from 'react-leaflet'
import { divIcon } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useLocation } from '../contexts/LocationContext'
import type { Coordinates } from '../contexts/LocationContext'
import { useSocket } from '../contexts/SocketContext'
import { useAuth } from '../contexts/AuthContext'
import { useNavigate } from 'react-router-dom'
import { api } from '../utils/api'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getServerUrl } from '../utils/networkHelpers'
import './MapView.css'

// Escape untrusted strings before interpolating into Leaflet divIcon HTML
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatDistance(distanceKm?: number): string | null {
  if (distanceKm == null || !Number.isFinite(distanceKm)) return null
  if (distanceKm < 1) {
    return `${Math.round(distanceKm * 1000)} m away`
  }
  return `${distanceKm.toFixed(2)} km away`
}

// Center only once on the initial GPS lock so users can pan freely to explore nearby people
function CenterOnFirstFix({ coords }: { coords: Coordinates }) {
  const map = useMap()
  const hasCenteredRef = useRef(false)

  useEffect(() => {
    if (!hasCenteredRef.current) {
      map.setView([coords.lat, coords.lng], map.getZoom())
      hasCenteredRef.current = true
    }
  }, [coords, map])

  return null
}

// Handles explicit "Recenter" button clicks
function RecenterControl({ coords }: { coords: Coordinates }) {
  const map = useMap()
  return (
    <button
      type="button"
      className="map-recenter-btn"
      onClick={() => map.flyTo([coords.lat, coords.lng], Math.max(map.getZoom(), 14), { duration: 0.6 })}
      title="Center on my location"
    >
      ⌖
    </button>
  )
}

function MapView() {
  const { currentCoords, isRequesting, error: locationError } = useLocation()
  const {
    nearbyUsers,
    connected,
    radiusKm,
    incomingRequestCount,
    sentRequestIds,
    markRequestSent,
    notifyRequestSent,
  } = useSocket()
  const { user } = useAuth()
  const navigate = useNavigate()
  const [sendingToId, setSendingToId] = useState<string | null>(null)
  const apiBaseUrl = useMemo(() => getServerUrl(), [])

  const joinUrl = (base: string, p: string) => {
    const normalizedPath = p.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!base) return `/${normalizedPath}`
    const b = base.replace(/\/+$/, '')
    return `${b}/${normalizedPath}`
  }

  const createUserMarker = ({
    name,
    avatarUrl,
    isSelf,
  }: {
    name: string
    avatarUrl?: string | null
    isSelf: boolean
  }) => {
    const safeName = escapeHtml(name || (isSelf ? 'You' : 'User'))
    const initial = escapeHtml((name || (isSelf ? 'Y' : '?')).trim().charAt(0).toUpperCase() || '?')
    const resolvedAvatar = avatarUrl ? encodeURI(joinUrl(apiBaseUrl, avatarUrl)) : ''

    const innerStyle = resolvedAvatar
      ? `style="background-image:url('${escapeHtml(resolvedAvatar)}')"`
      : ''

    return divIcon({
      className: `avatar-marker ${isSelf ? 'avatar-marker--self' : 'avatar-marker--other'}`,
      html: `
        <div class="avatar-marker__wrap">
          ${isSelf ? '<div class="avatar-marker__pulse"></div>' : ''}
          <div class="avatar-marker__inner ${resolvedAvatar ? 'has-image' : 'no-image'}" ${innerStyle}>
            ${resolvedAvatar ? '' : `<span class="avatar-marker__initial">${initial}</span>`}
          </div>
          ${!isSelf ? '<span class="avatar-marker__online-dot"></span>' : ''}
          <span class="avatar-marker__label">${isSelf ? 'You' : safeName}</span>
        </div>
      `,
      iconSize: [48, 64],
      iconAnchor: [24, 24],
      popupAnchor: [0, -24],
    })
  }

  if (locationError) {
    return (
      <div className="map-placeholder error">
        <div className="error-content">
          <h3>Location Access Required</h3>
          <p>{locationError}</p>
          <button onClick={() => window.location.reload()}>Retry</button>
        </div>
      </div>
    )
  }

  if (!currentCoords) {
    return (
      <div className="map-placeholder loading">
        <div className="loader-ring"></div>
        <span>{isRequesting ? 'Acquiring GPS Signal...' : 'Waiting for your location...'}</span>
      </div>
    )
  }

  const radiusMeters = radiusKm * 1000
  const myId = user?.id ? String(user.id) : null
  const visibleNearbyUsers = nearbyUsers.filter((u) => {
    if (!u || !u.id) return false
    if (myId && String(u.id) === myId) return false
    return (
      typeof u.coords?.lat === 'number' &&
      Number.isFinite(u.coords.lat) &&
      typeof u.coords?.lng === 'number' &&
      Number.isFinite(u.coords.lng)
    )
  })

  return (
    <div className="map-view-root">
      <MapContainer
        center={[currentCoords.lat, currentCoords.lng]}
        zoom={14}
        scrollWheelZoom
        className="map-view-container"
      >
        <TileLayer
          attribution="&copy; OpenStreetMap contributors"
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        <CenterOnFirstFix coords={currentCoords} />
        <RecenterControl coords={currentCoords} />

        {/* Current user's 3 km discovery radius */}
        <Circle
          center={[currentCoords.lat, currentCoords.lng]}
          radius={radiusMeters}
          pathOptions={{
            color: '#4ea8ff',
            weight: 2,
            fillColor: '#7ecbff',
            fillOpacity: 0.16,
          }}
        />

        {/* Current user marker */}
        <Marker
          position={[currentCoords.lat, currentCoords.lng]}
          zIndexOffset={1000}
          icon={createUserMarker({
            name: user?.username || 'You',
            avatarUrl: user?.profileImage?.path,
            isSelf: true,
          })}
        >
          <Popup>
            <div className="user-popup">
              <strong>{user?.username || 'You'} (You)</strong>
              <div className="user-popup__meta">Sharing live location within {radiusKm} km</div>
            </div>
          </Popup>
        </Marker>

        {/* Nearby active users within 3 km */}
        {visibleNearbyUsers.map((u) => {
          const distanceText = formatDistance(u.distanceKm)
          return (
            <Marker
              key={u.id}
              position={[u.coords.lat, u.coords.lng]}
              icon={createUserMarker({
                name: u.name,
                avatarUrl: u.avatarUrl,
                isSelf: false,
              })}
            >
              <Popup>
                <div className="user-popup">
                  <strong>{u.name}</strong>
                  {distanceText && <div className="user-popup__distance">{distanceText}</div>}
                  {u.status && <div className="user-popup__status">{u.status}</div>}
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <button
                      className="popup-btn view"
                      onClick={() => navigate(`/profile/${u.id}`)}
                    >
                      View
                    </button>
                    <button
                      className={`popup-btn catch ${sentRequestIds.includes(u.id) ? 'is-sent' : ''}`}
                      disabled={sendingToId === u.id || sentRequestIds.includes(u.id)}
                      onClick={async () => {
                        setSendingToId(u.id)
                        try {
                          const res = await api.authenticatedRequest<{ status?: string }>(
                            '/api/requests/send',
                            {
                              method: 'POST',
                              body: JSON.stringify({ targetUserId: u.id }),
                            }
                          )
                          if (res.success) {
                            const isMatch = res.data?.status === 'matched'
                            if (!isMatch) markRequestSent(u.id)
                            notifyRequestSent(
                              isMatch
                                ? `It's a match with ${u.name}!`
                                : `Request sent to ${u.name}!`,
                              isMatch
                            )
                          } else {
                            if (res.message?.toLowerCase().includes('already sent')) {
                              markRequestSent(u.id)
                            }
                            notifyRequestSent(res.message || 'Failed to send request.')
                          }
                        } finally {
                          setSendingToId(null)
                        }
                      }}
                    >
                      {sendingToId === u.id
                        ? 'Sending...'
                        : sentRequestIds.includes(u.id)
                          ? 'Sent ♥'
                          : 'Catch ♥'}
                    </button>
                  </div>
                </div>
              </Popup>
            </Marker>
          )
        })}
      </MapContainer>

      <div className="map-status-badge">
        <span className={`map-status-dot ${connected ? 'is-online' : 'is-syncing'}`} />
        <span>
          {visibleNearbyUsers.length} NEARBY · {radiusKm} KM
        </span>
      </div>

      <button className="map-requests-btn" onClick={() => navigate('/requests')}>
        <svg viewBox="0 0 24 24" className="map-requests-heart" aria-hidden="true">
          <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
        </svg>
        <span>Requests</span>
        {incomingRequestCount > 0 && (
          <span key={incomingRequestCount} className="map-requests-badge">
            {incomingRequestCount > 99 ? '99+' : incomingRequestCount}
          </span>
        )}
      </button>

      <div
        className="map-profile-btn"
        onClick={() => navigate(`/profile/${user?.id}`)}
      >
        {user?.profileImage?.path ? (
          <img
            src={joinUrl(apiBaseUrl, user.profileImage.path)}
            alt="My Profile"
          />
        ) : (
          <div className="map-profile-placeholder">
            {user?.username?.charAt(0).toUpperCase() || '?'}
          </div>
        )}
      </div>
    </div>
  )
}

export default MapView
