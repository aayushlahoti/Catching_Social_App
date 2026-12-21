import type { FormEvent } from 'react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useSocket } from '../contexts/SocketContext'
import type { ChatMessage } from '../contexts/SocketContext'
import { useAuth } from '../contexts/AuthContext'
import { api } from '../utils/api'
import { getServerUrl } from '../utils/networkHelpers'
import './ChatWindow.css'

type ChatPartner = {
  id: string
  username: string
  avatarUrl?: string | null
  profileImage?: { path?: string | null }
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function StatusTick({ status }: { status?: string }) {
  if (status === 'sending') return <span className="msg-tick msg-tick--sending">◷</span>
  if (status === 'read') return <span className="msg-tick msg-tick--read">✓✓</span>
  if (status === 'delivered') return <span className="msg-tick msg-tick--delivered">✓✓</span>
  if (status === 'failed') return <span className="msg-tick msg-tick--failed">!</span>
  return <span className="msg-tick">✓</span>
}

const MessageBubble = memo(function MessageBubble({
  msg,
  isMine,
  isGrouped,
}: {
  msg: ChatMessage
  isMine: boolean
  isGrouped: boolean
}) {
  return (
    <div
      className={`chat-row ${isMine ? 'is-mine' : 'is-theirs'} ${isGrouped ? 'is-grouped' : ''}`}
    >
      <div className={`chat-bubble ${isMine ? 'is-mine' : 'is-theirs'}`}>
        <div className="chat-bubble__text">{msg.message}</div>
        <div className="chat-bubble__meta">
          <span>{formatTime(msg.timestamp)}</span>
          {isMine && <StatusTick status={msg.status} />}
        </div>
      </div>
    </div>
  )
})

function ChatWindow() {
  const { chatId: otherUserId } = useParams<{ chatId: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const { socket, connected } = useSocket()
  const { user } = useAuth()

  const statePartner = (location.state as { otherUser?: ChatPartner } | null)?.otherUser
  const [fetchedPartner, setFetchedPartner] = useState<ChatPartner | null>(null)
  const partner = statePartner && String(statePartner.id) === String(otherUserId)
    ? statePartner
    : fetchedPartner && String(fetchedPartner.id) === String(otherUserId)
      ? fetchedPartner
      : null
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [ended, setEnded] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [partnerOnline, setPartnerOnline] = useState(true)
  const [partnerTyping, setPartnerTyping] = useState(false)
  const [chatError, setChatError] = useState<string | null>(null)

  const listEndRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const typingTimerRef = useRef<number | null>(null)
  const isTypingSentRef = useRef(false)
  const hasScrolledInitialRef = useRef(false)

  const apiBaseUrl = useMemo(() => getServerUrl(), [])
  const joinUrl = (base: string, p: string) => {
    const normalizedPath = p.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!base) return `/${normalizedPath}`
    return `${base.replace(/\/+$/, '')}/${normalizedPath}`
  }

  const myId = user?.id ? String(user.id) : ''

  // Fetch partner info if not already passed via router state
  useEffect(() => {
    if (!otherUserId || (statePartner && String(statePartner.id) === String(otherUserId))) return
    let cancelled = false
    api
      .authenticatedRequest<{ user: ChatPartner }>(`/api/users/${otherUserId}`)
      .then((res) => {
        if (!cancelled && res.success && res.data?.user) {
          setFetchedPartner(res.data.user)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [otherUserId, statePartner])

  const emitReadReceipt = useCallback(
    (msg: ChatMessage) => {
      if (!socket || !otherUserId) return
      if (String(msg.senderId) === String(otherUserId) && msg.id) {
        socket.emit('messageReceived', {
          senderId: String(otherUserId),
          messageId: String(msg.id),
        })
      }
    },
    [socket, otherUserId]
  )

  const upsertMessage = useCallback((incoming: ChatMessage) => {
    setMessages((prev) => {
      // Match optimistic message by clientTempId first
      if (incoming.clientTempId) {
        const tempIdx = prev.findIndex(
          (m) => m.clientTempId && m.clientTempId === incoming.clientTempId
        )
        if (tempIdx !== -1) {
          const next = [...prev]
          next[tempIdx] = { ...incoming }
          return next
        }
      }
      // Deduplicate by server id
      if (prev.some((m) => String(m.id) === String(incoming.id))) {
        return prev.map((m) => (String(m.id) === String(incoming.id) ? { ...m, ...incoming } : m))
      }
      return [...prev, incoming]
    })
  }, [])

  // Subscribe to chat socket events
  useEffect(() => {
    if (!socket || !otherUserId || !myId) return

    hasScrolledInitialRef.current = false

    const targetId = String(otherUserId)
    socket.emit('getChatHistory', { otherUserId: targetId })

    const onHistory = (payload: ChatMessage[] | { otherUserId?: string; isOnline?: boolean; messages?: ChatMessage[] }) => {
      setEnded(false)
      setChatError(null)
      setPartnerTyping(false)
      if (Array.isArray(payload)) {
        setMessages(payload)
      } else if (payload && typeof payload === 'object') {
        if (payload.otherUserId && String(payload.otherUserId) !== targetId) return
        if (typeof payload.isOnline === 'boolean') setPartnerOnline(payload.isOnline)
        const hist = Array.isArray(payload.messages) ? payload.messages : []
        setMessages(hist)
        // Mark latest received message read
        for (let i = hist.length - 1; i >= 0; i--) {
          if (String(hist[i].senderId) === targetId) {
            emitReadReceipt(hist[i])
            break
          }
        }
      }
      setIsLoading(false)
    }

    const onIncoming = (msg: ChatMessage) => {
      if (!msg) return
      const s = String(msg.senderId)
      const r = String(msg.receiverId)
      const belongs = (s === myId && r === targetId) || (s === targetId && r === myId)
      if (!belongs) return

      setChatError(null)
      upsertMessage({ ...msg, senderId: s, receiverId: r })
      if (s === targetId) {
        setPartnerTyping(false)
        emitReadReceipt(msg)
      }
    }

    const onTyping = (payload: { senderId?: string; isTyping?: boolean }) => {
      if (String(payload?.senderId) === targetId) {
        setPartnerTyping(Boolean(payload?.isTyping))
      }
    }

    const onPresence = (payload: { userId?: string; isOnline?: boolean }) => {
      if (String(payload?.userId) === targetId) {
        setPartnerOnline(Boolean(payload?.isOnline))
        if (!payload?.isOnline) setPartnerTyping(false)
      }
    }

    const onStatus = (payload: { messageId?: string; status?: string }) => {
      if (!payload?.messageId || !payload?.status) return
      setMessages((prev) =>
        prev.map((m) =>
          String(m.id) === String(payload.messageId) ? { ...m, status: payload.status } : m
        )
      )
    }

    const onChatDeleted = ({ roomId }: { roomId: string }) => {
      const expectedRoomId = [myId, targetId].sort().join('_')
      if (roomId === expectedRoomId) {
        setEnded(true)
        setPartnerTyping(false)
        setMessages([])
      }
    }

    const onError = (err: string | { message?: string }) => {
      const msg = typeof err === 'string' ? err : err?.message || 'Unable to send message'
      setChatError(msg)
    }

    socket.on('chat_history', onHistory)
    socket.on('new_message', onIncoming)
    socket.on('message_sent', onIncoming)
    socket.on('typing', onTyping)
    socket.on('user_presence', onPresence)
    socket.on('message_status', onStatus)
    socket.on('chat_deleted', onChatDeleted)
    socket.on('error', onError)

    return () => {
      if (isTypingSentRef.current) {
        socket.emit('stop_typing', { receiverId: targetId })
        isTypingSentRef.current = false
      }
      if (typingTimerRef.current) {
        window.clearTimeout(typingTimerRef.current)
        typingTimerRef.current = null
      }
      socket.off('chat_history', onHistory)
      socket.off('new_message', onIncoming)
      socket.off('message_sent', onIncoming)
      socket.off('typing', onTyping)
      socket.off('user_presence', onPresence)
      socket.off('message_status', onStatus)
      socket.off('chat_deleted', onChatDeleted)
      socket.off('error', onError)
    }
  }, [socket, otherUserId, myId, upsertMessage, emitReadReceipt])

  // Auto-scroll smoothly on new messages; instant jump on initial load
  useEffect(() => {
    const el = listEndRef.current
    if (!el) return
    if (!hasScrolledInitialRef.current && !isLoading) {
      el.scrollIntoView({ behavior: 'auto' })
      hasScrolledInitialRef.current = true
      return
    }
    el.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, partnerTyping, isLoading])

  // Focus input on mount
  useEffect(() => {
    inputRef.current?.focus()
  }, [otherUserId])

  const emitTypingStop = useCallback(() => {
    if (!socket || !otherUserId || !isTypingSentRef.current) return
    socket.emit('stop_typing', { receiverId: String(otherUserId) })
    isTypingSentRef.current = false
  }, [socket, otherUserId])

  const handleInputChange = (value: string) => {
    setInput(value)
    if (!socket || !otherUserId || ended) return

    if (value.trim()) {
      if (!isTypingSentRef.current) {
        socket.emit('typing', { receiverId: String(otherUserId), isTyping: true })
        isTypingSentRef.current = true
      }
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current)
      typingTimerRef.current = window.setTimeout(() => {
        emitTypingStop()
      }, 1500)
    } else {
      emitTypingStop()
    }
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = input.trim()
    if (!socket || !otherUserId || !myId || !trimmed || ended) return

    const targetId = String(otherUserId)
    const clientTempId = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const optimistic: ChatMessage = {
      id: clientTempId,
      clientTempId,
      senderId: myId,
      receiverId: targetId,
      message: trimmed,
      timestamp: new Date().toISOString(),
      status: 'sending',
    }

    // Instant UI update before server round-trip
    setMessages((prev) => [...prev, optimistic])
    setInput('')
    setChatError(null)
    emitTypingStop()
    inputRef.current?.focus()

    socket.emit(
      'sendMessage',
      { receiverId: targetId, message: trimmed, clientTempId },
      (ack?: { ok?: boolean; message?: ChatMessage; error?: string }) => {
        if (ack?.ok && ack.message) {
          upsertMessage({
            ...ack.message,
            senderId: String(ack.message.senderId),
            receiverId: String(ack.message.receiverId),
          })
        } else if (ack && ack.ok === false) {
          setMessages((prev) =>
            prev.map((m) =>
              m.clientTempId === clientTempId ? { ...m, status: 'failed' } : m
            )
          )
          setChatError(ack.error || 'Message failed to send')
        }
      }
    )
  }

  const partnerAvatar = partner?.avatarUrl || partner?.profileImage?.path || null
  const partnerName = partner?.username || 'Match'

  return (
    <div className="chat-window-root">
      {/* Glassmorphic Header */}
      <div className="chat-header">
        <button
          type="button"
          className="chat-back-btn"
          onClick={() => navigate(-1)}
          aria-label="Go back"
        >
          ←
        </button>

        <div
          className="chat-header__profile"
          onClick={() => otherUserId && navigate(`/profile/${otherUserId}`)}
        >
          <div className="chat-header__avatar-wrap">
            {partnerAvatar ? (
              <img
                src={joinUrl(apiBaseUrl, partnerAvatar)}
                alt={partnerName}
                className="chat-header__avatar"
              />
            ) : (
              <div className="chat-header__avatar chat-header__avatar--fallback">
                {partnerName.charAt(0).toUpperCase()}
              </div>
            )}
            <span
              className={`chat-header__dot ${partnerOnline && !ended ? 'is-online' : 'is-offline'}`}
            />
          </div>

          <div className="chat-header__info">
            <div className="chat-header__name">{partnerName}</div>
            <div className="chat-header__status">
              {ended
                ? 'Chat ended'
                : partnerTyping
                  ? 'typing...'
                  : !connected
                    ? 'reconnecting...'
                    : partnerOnline
                      ? 'Online'
                      : 'Offline'}
            </div>
          </div>
        </div>
      </div>

      {/* Banners */}
      {ended && (
        <div className="chat-banner">
          <span>Chat ended because someone went offline. No history is saved.</span>
          <button type="button" onClick={() => navigate('/requests')}>
            Requests
          </button>
        </div>
      )}

      {chatError && (
        <div className="chat-banner chat-banner--error">
          <span>{chatError}</span>
        </div>
      )}

      {/* Messages area */}
      <div className="chat-messages">
        {isLoading ? (
          <div className="chat-empty">Loading conversation...</div>
        ) : messages.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty__heart">♥</div>
            <div>Say hi to {partnerName}!</div>
          </div>
        ) : (
          messages.map((msg, idx) => {
            const isMine = String(msg.senderId) === myId
            const prev = idx > 0 ? messages[idx - 1] : null
            const isGrouped = Boolean(prev && String(prev.senderId) === String(msg.senderId))
            return (
              <MessageBubble
                key={msg.clientTempId || String(msg.id)}
                msg={msg}
                isMine={isMine}
                isGrouped={isGrouped}
              />
            )
          })
        )}

        {partnerTyping && !ended && (
          <div className="chat-row is-theirs">
            <div className="chat-typing-bubble" aria-label={`${partnerName} is typing`}>
              <span />
              <span />
              <span />
            </div>
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {/* Composer */}
      <form className="chat-input-row" onSubmit={handleSubmit}>
        <input
          ref={inputRef}
          className="chat-input"
          placeholder={ended ? 'Chat ended' : `Message ${partnerName}...`}
          value={input}
          onChange={(e) => handleInputChange(e.target.value)}
          disabled={ended}
          autoComplete="off"
        />
        <button
          type="submit"
          className="chat-send-btn"
          disabled={ended || !input.trim()}
          aria-label="Send message"
        >
          <svg viewBox="0 0 24 24" className="chat-send-icon" aria-hidden="true">
            <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
          </svg>
        </button>
      </form>
    </div>
  )
}

export default ChatWindow
