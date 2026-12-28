import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@repo/src/styles/app.css'
import App from '@repo/src/App.tsx'
import './demo.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div className="demo-ribbon" role="note">
      <strong>SAMPLE DATA</strong>
      <span>Illustrative demo with fictitious users and figures — not connected to any tenant or SharePoint site.</span>
    </div>
    <App />
    <div className="demo-badge" aria-hidden="true">
      Sample data
    </div>
  </StrictMode>,
)

// Screenshot helper: ?view=user switches the Consumption "View by" select to User
if (new URLSearchParams(location.search).get('view') === 'user') {
  const timer = setInterval(() => {
    const select = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.text.trim() === 'User') && [...s.options].some((o) => /spending policy/i.test(o.text)))
    if (!select) return
    clearInterval(timer)
    const option = [...select.options].find((o) => o.text.trim() === 'User')!
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, option.value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }, 200)
}
