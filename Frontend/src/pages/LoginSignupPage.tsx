import { useNavigate } from 'react-router-dom'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import Button from '../components/Button'
import GoogleAuthButton from '../components/GoogleAuthButton'
import './LoginSignupPage.css'

function LoginSignupPage() {
  const navigate = useNavigate()
  const { isAuthenticated, setAuth } = useAuth()

  const handleGoogleAuthenticated = (token: string, user: { id: string; username: string }) => {
    setAuth(token, user)
    navigate('/map')
  }

  // Redirect if already authenticated
  if (isAuthenticated) {
    return <Navigate to="/map" replace />
  }

  return (
    <div className="login-signup-page">
      <div className="geometric-background">
        <div className="bg-layer layer-1"></div>
        <div className="bg-layer layer-2"></div>
        <div className="bg-layer layer-3"></div>
      </div>
      <div className="content-container">
        <header className="auth-choice-heading">
          <p className="auth-choice-eyebrow">CATCHING</p>
          <h1>Meet people nearby.</h1>
          <p>Sign in or create an account to get started.</p>
        </header>
        <div className="buttons-container">
          <Button
            onClick={() => navigate('/login')}
            style={{
              width: '180px',
              height: '44px',
              borderRadius: '22px',
              background: '#D9D9D9',
              color: '#000000',
              fontWeight: 600,
            }}
          >
            LOG IN
          </Button>
          <Button
            onClick={() => navigate('/signup')}
            style={{
              width: '180px',
              height: '44px',
              borderRadius: '22px',
              background: '#D9D9D9',
              color: '#000000',
              fontWeight: 600,
              marginTop: '16px',
            }}
          >
            SIGN UP
          </Button>
        </div>
        <div className="auth-choice-google">
          <GoogleAuthButton label="continue" onAuthenticated={handleGoogleAuthenticated} />
        </div>
      </div>
    </div>
  )
}

export default LoginSignupPage
