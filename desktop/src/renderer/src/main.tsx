import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Popout } from './screens/Popout'
import './styles.css'

// Pop-out camera windows load the same page with #popout.
const popout = window.location.hash === '#popout'
createRoot(document.getElementById('root')!).render(<StrictMode>{popout ? <Popout /> : <App />}</StrictMode>)
