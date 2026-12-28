import { useNavigate } from 'react-router-dom'
import { useSocket } from '../contexts/SocketContext'
import './RequestNotificationToast.css'

function HeartIcon() {
  return (
    <svg viewBox="0 0 24 24" className="heart-icon-svg" aria-hidden="true">
      <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
    </svg>
  )
}

function RequestNotificationToast() {
  const navigate = useNavigate()
  const {
    incomingRequestCount,
    latestRequestAlert,
    latestMatchAlert,
    latestSentToast,
    latestLikeAlert,
    dismissRequestAlert,
    dismissMatchAlert,
    dismissSentToast,
    dismissLikeAlert,
  } = useSocket()

  return (
    <div className="req-toast-stack" aria-live="polite">
      {/* Incoming request pop-up notification with Heart + red count badge */}
      {latestRequestAlert && (
        <div
          key={`req-${latestRequestAlert.popKey}`}
          className="req-toast req-toast--incoming"
          role="button"
          tabIndex={0}
          onClick={() => {
            dismissRequestAlert()
            navigate('/requests')
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              dismissRequestAlert()
              navigate('/requests')
            }
          }}
        >
          <div className="req-toast__heart-wrap">
            <div className="req-toast__heart-circle">
              <HeartIcon />
            </div>
            <span className="req-toast__count-badge">
              {Math.max(1, incomingRequestCount || latestRequestAlert.pendingCount)}
            </span>
          </div>

          <div className="req-toast__body">
            <div className="req-toast__title">
              New Request!
            </div>
            <div className="req-toast__text">
              <strong>{latestRequestAlert.from?.username || 'Someone'}</strong> wants to catch up
            </div>
          </div>

          <button
            type="button"
            className="req-toast__action"
            onClick={(e) => {
              e.stopPropagation()
              dismissRequestAlert()
              navigate('/requests')
            }}
          >
            View
          </button>

          <button
            type="button"
            className="req-toast__close"
            aria-label="Dismiss notification"
            onClick={(e) => {
              e.stopPropagation()
              dismissRequestAlert()
            }}
          >
            ×
          </button>
        </div>
      )}

      {/* Incoming like pop-up */}
      {latestLikeAlert && (
        <div
          key={`like-${latestLikeAlert.popKey}`}
          className="req-toast req-toast--incoming"
          role="button"
          tabIndex={0}
          onClick={() => {
            const targetId = latestLikeAlert.from.userId
            dismissLikeAlert()
            if (targetId) navigate(`/profile/${targetId}`)
          }}
        >
          <div className="req-toast__heart-wrap">
            <div className="req-toast__heart-circle">
              <HeartIcon />
            </div>
          </div>
          <div className="req-toast__body">
            <div className="req-toast__title">New Like!</div>
            <div className="req-toast__text">
              <strong>{latestLikeAlert.from.userName}</strong> liked your profile
            </div>
          </div>
          <button
            type="button"
            className="req-toast__action"
            onClick={(e) => {
              e.stopPropagation()
              const targetId = latestLikeAlert.from.userId
              dismissLikeAlert()
              if (targetId) navigate(`/profile/${targetId}`)
            }}
          >
            View
          </button>
          <button
            type="button"
            className="req-toast__close"
            aria-label="Dismiss like notification"
            onClick={(e) => {
              e.stopPropagation()
              dismissLikeAlert()
            }}
          >
            ×
          </button>
        </div>
      )}

      {/* Mutual match / request accepted pop-up */}
      {latestMatchAlert && (
        <div
          key={`match-${latestMatchAlert.popKey}`}
          className="req-toast req-toast--match"
        >
          <div className="req-toast__heart-wrap">
            <div className="req-toast__heart-circle req-toast__heart-circle--match">
              <HeartIcon />
            </div>
          </div>

          <div className="req-toast__body">
            <div className="req-toast__title">It&apos;s a Match!</div>
            <div className="req-toast__text">
              You and <strong>{latestMatchAlert.user?.username || 'your match'}</strong> can chat now
            </div>
          </div>

          <button
            type="button"
            className="req-toast__action req-toast__action--chat"
            onClick={() => {
              const target = latestMatchAlert.user
              dismissMatchAlert()
              navigate(`/chat/${target.id}`, { state: { otherUser: target } })
            }}
          >
            Chat
          </button>

          <button
            type="button"
            className="req-toast__close"
            aria-label="Dismiss match notification"
            onClick={dismissMatchAlert}
          >
            ×
          </button>
        </div>
      )}

      {/* Confirmation pop when sending a request */}
      {latestSentToast && (
        <div
          key={`sent-${latestSentToast.popKey}`}
          className={`req-toast req-toast--sent ${latestSentToast.isMatch ? 'is-match' : ''}`}
          onClick={dismissSentToast}
        >
          <div className="req-toast__mini-heart">
            <HeartIcon />
          </div>
          <span className="req-toast__sent-text">{latestSentToast.message}</span>
        </div>
      )}
    </div>
  )
}

export default RequestNotificationToast
