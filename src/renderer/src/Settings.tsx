import { useEffect, useRef, useState } from 'react'
import { mergeImport, parseCatalogText, type ImportPick, type ParsedCatalog } from '../../shared/catalogIo'
import { isMockHost, nameFromHost } from '../../shared/naming'
import type { AppConfig, CustomButton, DeviceConfig, MockStatus, WebStatus } from '../../shared/types'
import { api, errorText } from './api'
import ImportCatalogDialog from './ImportCatalogDialog'
import Modal from './Modal'
import { Hint, VerboseContext } from './verbose'

interface Props {
  config: AppConfig
  onSave(config: AppConfig): Promise<void>
}

export default function Settings({ config, onSave }: Props): React.JSX.Element {
  const [draft, setDraft] = useState<AppConfig>(config)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [askMaster, setAskMaster] = useState<'expert' | 'developer' | null>(null)
  useEffect(() => setDraft(config), [config])

  const dirty = JSON.stringify(draft) !== JSON.stringify(config)
  const setButton = (id: string, patch: Partial<CustomButton>): void =>
    setDraft((d) => ({ ...d, buttons: d.buttons.map((x) => (x.id === id ? { ...x, ...patch } : x)) }))

  const moveButton = (index: number, delta: number): void =>
    setDraft((d) => {
      const buttons = [...d.buttons]
      const target = index + delta
      if (target < 0 || target >= buttons.length) return d
      ;[buttons[index], buttons[target]] = [buttons[target], buttons[index]]
      return { ...d, buttons }
    })

  const validate = (): string | null => {
    for (const b of draft.buttons) if (!b.label || !b.command) return 'Every button needs a label and a command.'
    return null
  }

  const save = async (): Promise<void> => {
    const problem = validate()
    if (problem) return setMessage({ kind: 'error', text: problem })
    setSaving(true)
    const mocks = config.developerMode && !draft.developerMode ? draft.devices.filter(isMock).length : 0
    try {
      await onSave(draft)
      setMessage({ kind: 'ok', text: mocks ? `Saved. ${mocks} mock device(s) hidden until developer mode is on.` : 'Saved.' })
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message })
    } finally {
      setSaving(false)
    }
  }

  // Preview the verbose switch on this page before it is saved.
  return (
    <VerboseContext.Provider value={draft.verbose}>
      <div className="settings">
        <div className="settings-bar">
          <h2>Settings</h2>
          <div className="spacer" />
          {message && <span className={message.kind === 'ok' ? 'msg-ok' : 'msg-error'}>{message.text}</span>}
          <button onClick={() => void api.openConfigFolder()}>Open config folder</button>
          <button disabled={!dirty || saving} onClick={() => setDraft(config)}>
            Revert
          </button>
          <button className="primary" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>

        <section className="panel">
          <h3>General</h3>
          <div className="form-grid">
            <label>Default username</label>
            <input
              value={draft.defaultUsername}
              onChange={(e) => setDraft((d) => ({ ...d, defaultUsername: e.target.value.trim() }))}
            />
            <label>Default password</label>
            <input
              type="password"
              placeholder={draft.hasDefaultPassword ? (draft.verbose ? '•••••• (stored, type to change)' : 'stored') : undefined}
              value={draft.defaultPassword ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, defaultPassword: e.target.value || undefined }))}
            />
            <label>Status refresh</label>
            <div className="row">
              <input
                className="narrow"
                type="number"
                min={1}
                step={1}
                value={draft.pollIntervalMs / 1000}
                onChange={(e) => setDraft((d) => ({ ...d, pollIntervalMs: Math.max(1, Number(e.target.value)) * 1000 }))}
              />
              <span className="muted">seconds</span>
            </div>
            <label>Mode</label>
            <div className="row">
              <select
                value={draft.developerMode ? 'developer' : draft.expertMode ? 'expert' : 'normal'}
                onChange={(e) => {
                  const mode = e.target.value as 'normal' | 'expert' | 'developer'
                  if (mode !== 'normal' && !config.expertMode) {
                    setAskMaster(mode)
                    return
                  }
                  setDraft((d) => ({ ...d, expertMode: mode !== 'normal', developerMode: mode === 'developer' }))
                }}
              >
                <option value="normal">Normal</option>
                <option value="expert">Expert</option>
                <option value="developer">Developer</option>
              </select>
              <Hint>
                <span className="muted small">
                  expert mode (asks for the master password) shows the Programs, Checks and Actions pages and lets you open
                  a device's checks and actions for editing from its screen; developer mode is expert mode plus mock
                  devices; normal mode only runs programs, checks and actions
                </span>
              </Hint>
            </div>
            <label>Verbose</label>
            <label className="inline">
              <input
                type="checkbox"
                checked={draft.verbose}
                onChange={(e) => setDraft((d) => ({ ...d, verbose: e.target.checked }))}
              />
              <Hint>
                <span className="muted small">show instructions, examples and detailed placeholders</span>
              </Hint>
            </label>
            <label>Web server</label>
            <div className="row wrap">
              <label className="inline">
                <input
                  type="checkbox"
                  checked={!!draft.webServer}
                  onChange={(e) => setDraft((d) => ({ ...d, webServer: e.target.checked }))}
                />
                <span>Host Corral on a port</span>
              </label>
              <input
                className="narrow"
                type="number"
                min={1}
                max={65535}
                value={draft.webPort || 8787}
                onChange={(e) => setDraft((d) => ({ ...d, webPort: Math.min(65535, Math.max(1, Number(e.target.value) || 1)) }))}
              />
              <Hint>
                <span className="muted small">
                  anyone who can reach this PC can open the same Corral UI in Chrome and control devices after the master
                  password. The connection is not encrypted; use it on a trusted network or put HTTPS in front. Windows may
                  ask to allow Corral on the network.
                </span>
              </Hint>
            </div>
            <WebServerStatus enabled={config.webServer} />
            <label>Fast SSH ciphers</label>
            <label className="inline">
              <input
                type="checkbox"
                checked={draft.fastSshCiphers}
                onChange={(e) => setDraft((d) => ({ ...d, fastSshCiphers: e.target.checked }))}
              />
              <Hint>
                <span className="muted small">
                  prefer AES-GCM (then AES-CTR) for shells and file transfers (still encrypted; can be a bit quicker).
                  Saving reconnects open SSH sessions
                </span>
              </Hint>
            </label>
          </div>
          <Hint>
            <p className="muted small">
              Passwords are stored encrypted in <code>vault.json</code> with your master password (AES-256-GCM, scrypt).
              To move to a new PC, copy <code>config.json</code> and <code>vault.json</code> from the config folder; unlock
              there with the same master password. The status dot only checks that the SSH port answers; nothing logs
              in until you open a device or run its checks.
            </p>
          </Hint>
        </section>

        <CatalogIo config={config} dirty={dirty} onSave={onSave} />

        <section className="panel">
          <h3>Custom buttons</h3>
          <Hint>
            <p className="muted small">
              <b>exec</b> runs the command in the background and shows its output. Tick <b>sudo</b> to run it as root using the device's stored password.{' '}
              <b>terminal</b> types the command into the open terminal, for interactive programs.
            </p>
          </Hint>
          <table className="table">
            <thead>
              <tr>
                <th />
                <th>Label</th>
                <th>Command</th>
                <th>Mode</th>
                <th>sudo</th>
                <th>Confirm</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {draft.buttons.map((b, i) => (
                <tr key={b.id}>
                  <td className="nowrap">
                    <button onClick={() => moveButton(i, -1)} disabled={i === 0}>
                      ↑
                    </button>
                    <button onClick={() => moveButton(i, 1)} disabled={i === draft.buttons.length - 1}>
                      ↓
                    </button>
                  </td>
                  <td>
                    <input value={b.label} onChange={(e) => setButton(b.id, { label: e.target.value })} />
                  </td>
                  <td className="wide">
                    <input
                      className="mono"
                      value={b.command}
                      onChange={(e) => setButton(b.id, { command: e.target.value })}
                    />
                  </td>
                  <td>
                    <select
                      value={b.target}
                      onChange={(e) => {
                        const target = e.target.value as CustomButton['target']
                        setButton(b.id, { target, sudo: target === 'exec' ? b.sudo : undefined })
                      }}
                    >
                      <option value="exec">exec</option>
                      <option value="terminal">terminal</option>
                    </select>
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      disabled={b.target !== 'exec'}
                      checked={!!b.sudo}
                      onChange={(e) => setButton(b.id, { sudo: e.target.checked || undefined })}
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      checked={!!b.confirm}
                      onChange={(e) => setButton(b.id, { confirm: e.target.checked || undefined })}
                    />
                  </td>
                  <td>
                    <button
                      className="danger"
                      onClick={() => setDraft((x) => ({ ...x, buttons: x.buttons.filter((y) => y.id !== b.id) }))}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            onClick={() =>
              setDraft((d) => ({
                ...d,
                buttons: [...d.buttons, { id: crypto.randomUUID(), label: '', command: '', target: 'exec' }]
              }))
            }
          >
            + Add button
          </button>
        </section>

        {config.developerMode && <MockDevices config={config} dirty={dirty} onSave={onSave} />}

        <ChangeMasterPassword />
        {askMaster && (
          <MasterPrompt
            developer={askMaster === 'developer'}
            onClose={() => setAskMaster(null)}
            onOk={() => {
              const developer = askMaster === 'developer'
              setAskMaster(null)
              setDraft((d) => ({ ...d, expertMode: true, developerMode: developer }))
            }}
          />
        )}
      </div>
    </VerboseContext.Provider>
  )
}

const isMock = (d: DeviceConfig): boolean => isMockHost(d.host)

function WebServerStatus({ enabled }: { enabled: boolean }): React.JSX.Element | null {
  const [status, setStatus] = useState<WebStatus | null>(null)
  useEffect(() => {
    let stop = false
    const load = (): void => {
      void api.webStatus().then((s) => {
        if (!stop) setStatus(s)
      })
    }
    load()
    const timer = setInterval(load, 2000)
    return () => {
      stop = true
      clearInterval(timer)
    }
  }, [enabled])
  if (!status) return null
  return (
    <>
      <label />
      <div className="row wrap">
        {status.error ? (
          <span className="msg-error small">{status.error}</span>
        ) : status.running ? (
          <span className="msg-ok small">
            Running:{' '}
            {status.urls.map((url, i) => (
              <span key={url}>
                {i > 0 ? ' · ' : ''}
                <a href={url} target="_blank" rel="noreferrer">
                  {url}
                </a>
              </span>
            ))}
          </span>
        ) : (
          <span className="muted small">{enabled ? 'Not running' : 'Off'}</span>
        )}
      </div>
    </>
  )
}

/** Export / import programs, checks and actions as catalog JSON. */
function CatalogIo({ config, dirty, onSave }: Props & { dirty: boolean }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [incoming, setIncoming] = useState<{ name: string; parsed: ParsedCatalog } | null>(null)

  const exportAll = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const file = await api.exportCatalog()
      if (file) setMessage({ kind: 'ok', text: `Exported to ${file}` })
    } catch (err) {
      setMessage({ kind: 'error', text: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  const openImport = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const file = await api.readCatalogFile()
      if (!file) return
      setIncoming({ name: file.name, parsed: parseCatalogText(file.text) })
    } catch (err) {
      setMessage({ kind: 'error', text: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  const applyImport = async (pick: ImportPick): Promise<void> => {
    if (!incoming) return
    const next = mergeImport(config, incoming.parsed.catalog, pick)
    await onSave({ ...config, ...next })
    const added =
      next.programs.length -
      config.programs.length +
      (next.checks.length - config.checks.length) +
      (next.actions.length - config.actions.length) +
      (next.functions.length - config.functions.length)
    setIncoming(null)
    setMessage({ kind: 'ok', text: added ? `Imported ${added} item${added === 1 ? '' : 's'}.` : 'Nothing new to import.' })
  }

  return (
    <section className="panel">
      <h3>Programs, checks and actions</h3>
      <Hint>
        <p className="muted small">
          Export writes every program, check and action (including custom actions) to a JSON file. Import opens that
          file and lets you add all of them or only the ones you tick, without replacing what you already have.
        </p>
      </Hint>
      <div className="row wrap">
        <button disabled={busy || dirty} onClick={() => void exportAll()}>
          Export…
        </button>
        <button disabled={busy || dirty} onClick={() => void openImport()}>
          Import…
        </button>
        {dirty ? (
          <span className="muted small">Save or revert the settings above first.</span>
        ) : (
          message && <span className={`small ${message.kind === 'ok' ? 'msg-ok' : 'msg-error'}`}>{message.text}</span>
        )}
      </div>
      {incoming && (
        <ImportCatalogDialog
          fileName={incoming.name}
          parsed={incoming.parsed}
          existing={config}
          onClose={() => setIncoming(null)}
          onImport={applyImport}
        />
      )}
    </section>
  )
}

/** Developer mode: fake devices served by this app on 127.0.0.N, and adding them as devices. */
function MockDevices({ config, dirty, onSave }: Props & { dirty: boolean }): React.JSX.Element {
  const [status, setStatus] = useState<MockStatus>({ running: false, hosts: [] })
  const [count, setCount] = useState(5)
  const [port, setPort] = useState(2201)
  const [password, setPassword] = useState('nvidia')
  const [programId, setProgramId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  useEffect(
    () =>
      void api.mockStatus().then((s) => {
        setStatus(s)
        if (!s.running) return
        setCount(s.hosts.length)
        setPort(s.hosts[0].port)
        setPassword(s.password ?? 'nvidia')
      }),
    []
  )

  const mockDevices = config.devices.filter(isMock)
  const missing = status.hosts.filter((h) => !config.devices.some((d) => d.host === h.host && d.port === h.port))

  const act = async (work: () => Promise<string>): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      setMessage({ kind: 'ok', text: await work() })
    } catch (err) {
      setMessage({ kind: 'error', text: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  const start = (): Promise<void> =>
    act(async () => {
      const s = await api.startMocks(count, port, password)
      setStatus(s)
      return `Started ${s.hosts.length}.`
    })
  const stop = (): Promise<void> =>
    act(async () => {
      setStatus(await api.stopMocks())
      return 'Stopped.'
    })
  const addDevices = (): Promise<void> =>
    act(async () => {
      const added: DeviceConfig[] = missing.map((h) => ({
        id: crypto.randomUUID(),
        name: nameFromHost(h.host),
        host: h.host,
        port: h.port,
        username: 'nvidia',
        auth: 'custom',
        password: status.password,
        programId: programId || undefined
      }))
      await onSave({ ...config, devices: [...config.devices, ...added] })
      return `Added ${added.length} device(s).`
    })
  const removeDevices = (): Promise<void> =>
    act(async () => {
      if (!confirm(`Remove ${mockDevices.length} mock device(s) (address 127.x.x.x)?`)) return ''
      await onSave({ ...config, devices: config.devices.filter((d) => !isMock(d)) })
      return `Removed ${mockDevices.length} device(s).`
    })

  const first = status.hosts[0]
  const last = status.hosts[status.hosts.length - 1]
  return (
    <section className="panel">
      <h3>Mock devices</h3>
      <Hint>
        <p className="muted small">
          Fake devices served by this app on <code>127.0.0.1</code>, <code>127.0.0.2</code>, … (device names 1, 2, …),
          for trying programs, checks and actions without hardware. They accept any username with the password below
          (also for sudo), keep their files in <code>%TEMP%\mock-jetson-N</code>, answer check commands with made-up
          values (mock 2 has 9 instead of 12 <code>.bin</code> files, mock 3 has different checksums, paths containing{' '}
          <code>missing</code> don't exist) and fail any command containing <code>mock-fail</code>. They stop when the app
          closes.
        </p>
      </Hint>
      <div className="form-grid">
        <label>Status</label>
        <span className={status.running ? 'msg-ok' : 'muted'}>
          {status.running
            ? `${status.hosts.length} running on ${first.host}${status.hosts.length > 1 ? ` to ${last.host}` : ''}, port ${first.port}`
            : 'Not running'}
        </span>
        <label>How many</label>
        <div className="row">
          <input className="narrow" type="number" min={1} max={30} value={count} onChange={(e) => setCount(Number(e.target.value))} />
          <span className="muted">port</span>
          <input className="narrow" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value))} />
          <span className="muted">password</span>
          <input className="narrow" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <label />
        <div className="row wrap">
          <button className="primary" disabled={busy || !(count >= 1 && count <= 30) || !password} onClick={() => void start()}>
            {status.running ? 'Restart' : 'Start'}
          </button>
          <button disabled={busy || !status.running} onClick={() => void stop()}>
            Stop
          </button>
        </div>
        <label>Devices</label>
        <div className="row wrap">
          <select value={programId} onChange={(e) => setProgramId(e.target.value)}>
            <option value="">no program</option>
            {config.programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button disabled={busy || dirty || missing.length === 0} onClick={() => void addDevices()}>
            {missing.length > 0 ? `Add ${missing.length} as devices` : 'Add as devices'}
          </button>
          <button className="danger" disabled={busy || dirty || mockDevices.length === 0} onClick={() => void removeDevices()}>
            Remove mock devices ({mockDevices.length})
          </button>
        </div>
        {(message?.text || dirty) && (
          <>
            <label />
            {dirty ? (
              <span className="muted small">Save or revert the settings above first.</span>
            ) : (
              <span className={`small ${message?.kind === 'ok' ? 'msg-ok' : 'msg-error'}`}>{message?.text}</span>
            )}
          </>
        )}
      </div>
    </section>
  )
}

/** Expert or developer mode is turned on only with the master password. */
function MasterPrompt(props: { developer?: boolean; onOk(): void; onClose(): void }): React.JSX.Element {
  const [master, setMaster] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  const submit = async (): Promise<void> => {
    if (!master || busy) return
    setBusy(true)
    try {
      if (await api.verifyMaster(master)) return props.onOk()
      setError('Wrong master password.')
      input.current?.select()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      className="compact"
      title={props.developer ? 'Turn on developer mode' : 'Turn on expert mode'}
      onClose={props.onClose}
      foot={
        <>
          {error && <span className="msg-error small dialog-error">{error}</span>}
          <div className="spacer" />
          <button onClick={props.onClose}>Cancel</button>
          <button className="primary" disabled={!master || busy} onClick={() => void submit()}>
            {busy ? 'Checking…' : 'Continue'}
          </button>
        </>
      }
    >
      <form
        className="form-grid wide"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label>Master password</label>
        <input
          ref={input}
          type="password"
          value={master}
          onChange={(e) => {
            setMaster(e.target.value)
            setError('')
          }}
        />
        <button type="submit" hidden />
      </form>
      <Hint>
        <p className="muted small">
          {props.developer
            ? 'Developer mode includes expert mode, so it asks for the master password.'
            : 'Expert mode can change programs, checks and actions, so it asks for the master password.'}
        </p>
      </Hint>
    </Modal>
  )
}

function ChangeMasterPassword(): React.JSX.Element {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const submit = async (): Promise<void> => {
    if (next.length < 8) return setMessage({ kind: 'error', text: 'Use at least 8 characters.' })
    if (next !== repeat) return setMessage({ kind: 'error', text: 'The new passwords do not match.' })
    setBusy(true)
    try {
      const ok = await api.changeMaster(current, next)
      setMessage(ok ? { kind: 'ok', text: 'Master password changed.' } : { kind: 'error', text: 'Current password is wrong.' })
      if (ok) {
        setCurrent('')
        setNext('')
        setRepeat('')
      }
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel">
      <h3>Master password</h3>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <input type="password" placeholder="Current" value={current} onChange={(e) => setCurrent(e.target.value)} />
        <input type="password" placeholder="New" value={next} onChange={(e) => setNext(e.target.value)} />
        <input type="password" placeholder="Repeat new" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        <button type="submit" disabled={busy || !current || !next}>
          {busy ? 'Working…' : 'Change'}
        </button>
        {message && <span className={message.kind === 'ok' ? 'msg-ok' : 'msg-error'}>{message.text}</span>}
      </form>
    </section>
  )
}
