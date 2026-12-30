import { useState } from 'react'
import './Input.css'

interface InputProps {
  id: string
  label: string
  type: string
  value: string
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  required?: boolean
  error?: string
}

function Input({ id, label, type, value, onChange, required = false, error }: InputProps) {
  const [isPasswordVisible, setIsPasswordVisible] = useState(false)
  const isPassword = type === 'password'

  return (
    <div className="input-container">
      <label htmlFor={id} className="input-label">
        {label}
      </label>
      <div className="input-control">
        <input
          id={id}
          type={isPassword && isPasswordVisible ? 'text' : type}
          value={value}
          onChange={onChange}
          required={required}
          className={`custom-input ${isPassword ? 'custom-input-password' : ''} ${error ? 'input-error' : ''}`}
        />
        {isPassword && (
          <button
            type="button"
            className="password-visibility-toggle"
            onClick={() => setIsPasswordVisible(visible => !visible)}
            aria-label={isPasswordVisible ? 'Hide password' : 'Show password'}
            aria-pressed={isPasswordVisible}
            title={isPasswordVisible ? 'Hide password' : 'Show password'}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              {isPasswordVisible ? (
                <>
                  <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
                  <circle cx="12" cy="12" r="3" />
                </>
              ) : (
                <>
                  <path d="m3 3 18 18" />
                  <path d="M10.6 5.2A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a15.7 15.7 0 0 1-3.1 3.8M6.2 6.2C3.5 8 2 12 2 12s3.6 7 10 7c1.4 0 2.7-.3 3.8-.8" />
                  <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
                </>
              )}
            </svg>
          </button>
        )}
      </div>
      {error && <span className="error-message">{error}</span>}
    </div>
  )
}

export default Input
