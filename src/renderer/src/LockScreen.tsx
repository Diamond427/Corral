import { useState } from 'react'
import { api } from './api'
import { AppIcon } from './icons'

interface Props {
  exists: boolean
  onUnlocked(): void
  onReset(): void
}

export default function LockScreen({ exists, onUnlocked, onReset }: Props): React.JSX.Element {
  const [master, setMaster] = useState('')
  const [confirmMaster, setConfirmMaster] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (): Promise<void> => {
    setError('')
    if (!exists) {
      if (master.length < 8) return setError('Use at least 8 characters.')
      if (master !== confirmMaster) return setError('The two passwords do not match.')
    }
    setBusy(true)
    try {
      if (exists) {
        if (await api.unlockVault(master)) onUnlocked()
        else setError('Wrong master password.')
      } else {
        await api.createVault(master)
        onUnlocked()
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
      setMaster('')
      setConfirmMaster('')
    }
  }

  const reset = async (): Promise<void> => {
    const ok = confirm(
      'Reset the master password?\n\nAll stored device passwords will be deleted. Devices, groups and buttons are kept.'
    )
    if (!ok) return
    await api.resetVault()
    onReset()
  }

  return (
    <div className="lock">
      <form
        className="lock-box"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="lock-brand">
          <AppIcon size={44} />
          Corral
        </div>
        <h2>{exists ? 'Unlock' : 'Create a master password'}</h2>
        <p className="muted small">
          {exists
            ? 'Enter the master password to decrypt the stored device passwords.'
            : 'It encrypts every device password stored by this app. It cannot be recovered if you forget it.'}
        </p>
        <input
          type="password"
          autoFocus
          placeholder="Master password"
          value={master}
          onChange={(e) => setMaster(e.target.value)}
        />
        {!exists && (
          <input
            type="password"
            placeholder="Repeat master password"
            value={confirmMaster}
            onChange={(e) => setConfirmMaster(e.target.value)}
          />
        )}
        {error && <div className="msg-error small">{error}</div>}
        <button className="primary" type="submit" disabled={busy || !master}>
          {busy ? 'Working…' : exists ? 'Unlock' : 'Create and continue'}
        </button>
        {exists && !window.corralWeb && (
          <button type="button" className="link" onClick={() => void reset()}>
            Forgot it? Reset master password
          </button>
        )}
      </form>
    </div>
  )
}
