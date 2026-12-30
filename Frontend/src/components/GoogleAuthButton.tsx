import { useState } from 'react'
import { GoogleLogin } from '@react-oauth/google'
import { api } from '../utils/api'
import './GoogleAuthButton.css'

interface GoogleUser {
  id: string
  username: string
}

interface GoogleAuthButtonProps {
  label: 'login' | 'signup' | 'continue'
  onAuthenticated: (token: string, user: GoogleUser) => void
}

function GoogleAuthButton({ label, onAuthenticated }: GoogleAuthButtonProps) {
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID

  const handleSuccess = async (credential?: string) => {
    if (!credential) {
      setError('Google did not return a sign-in credential. Please try again.')
      return
    }

    setError('')
    setIsSubmitting(true)
    const result = await api.googleLogin(credential)
    setIsSubmitting(false)

    if (result.success && result.accessToken && result.user) {
      onAuthenticated(result.accessToken, result.user)
    } else {
      setError(result.message || 'Google sign-in failed. Please try again.')
    }
  }

  return (
    <section className="google-auth-section" aria-label="Google authentication">
      <div className="google-auth-divider"><span>or continue with</span></div>
      {clientId ? (
        <div className={`google-auth-control${isSubmitting ? ' is-loading' : ''}`}>
          <GoogleLogin
            onSuccess={(response) => void handleSuccess(response.credential)}
            onError={() => setError('Google sign-in was cancelled or failed. Please try again.')}
            text={label === 'signup' ? 'signup_with' : label === 'continue' ? 'continue_with' : 'signin_with'}
            theme="outline"
            shape="pill"
            size="large"
            width="360"
          />
          {isSubmitting && <span className="google-auth-loading">Signing you in…</span>}
        </div>
      ) : (
        <p className="google-auth-unconfigured">Google sign-in will be available after setup.</p>
      )}
      {error && <p className="google-auth-error" role="alert">{error}</p>}
    </section>
  )
}

export default GoogleAuthButton