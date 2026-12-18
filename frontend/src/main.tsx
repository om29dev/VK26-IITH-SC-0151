import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, HashRouter } from 'react-router'
import './index.css'
import App from './App.tsx'
import { AuthGate } from './components/auth/AuthGate.tsx'

const Router = import.meta.env.VITE_SIMULATION_MODE === 'true' ? HashRouter : BrowserRouter

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Router>
      {import.meta.env.VITE_SIMULATION_MODE === 'true' ? (
        <App />
      ) : (
        <AuthGate>
          <App />
        </AuthGate>
      )}
    </Router>
  </StrictMode>,
)
