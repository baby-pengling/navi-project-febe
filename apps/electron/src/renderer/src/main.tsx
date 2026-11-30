import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { FloatingWidget } from './screens/floating/FloatingWidget'

// One renderer bundle for both windows: the main window, and the floating widget at `#widget`.
const isWidget = window.location.hash === '#widget'
if (isWidget) document.body.classList.add('widget')
// macOS main window: no title bar (the main process hides it). The content starts under the
// traffic lights, so a thin strip at the top keeps the window draggable.
else if (/Mac/.test(navigator.userAgent)) {
  document.body.classList.add('mac-titlebar')
  const strip = document.createElement('div')
  strip.className = 'titlebar-drag'
  document.body.appendChild(strip)
}

createRoot(document.getElementById('root')!).render(<StrictMode>{isWidget ? <FloatingWidget /> : <App />}</StrictMode>)
