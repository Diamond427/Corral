import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { installWebApi } from './webApi'
import App from './App'

if (!window.api && (location.protocol === 'http:' || location.protocol === 'https:')) installWebApi()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.api ? <App /> : <div className="loading">Open this page through the Corral app, not a browser.</div>}
  </StrictMode>
)
