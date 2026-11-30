import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { UpdatePrompt } from './components/UpdatePrompt'
import { LaunchScreen } from './components/LaunchScreen'

// Como una app nativa: iOS ignora user-scalable=no, así que el zoom con dos dedos se bloquea aquí.
// (Los campos de texto usan 16 px o más para que iOS tampoco haga zoom al enfocarlos.)
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(ev, (e) => e.preventDefault(), { passive: false })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <UpdatePrompt />
    <LaunchScreen />
  </StrictMode>,
)
