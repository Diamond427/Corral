import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import App from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.api ? <App /> : <div className="loading">Open this page through the Jetson Manager app, not a browser.</div>}
  </StrictMode>
)
