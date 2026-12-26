import type { ResultMode } from '../lib/resultLayout'

export default function ViewIcon({ mode, editing = false }: { mode: ResultMode; editing?: boolean }) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="currentColor">
    {mode === 'basic' ? <path d="M2 2h7v7H2zm9 0h7v7h-7zM2 11h7v7H2zm9 0h7v7h-7z" />
      : mode === 'detailed' ? <path d="M1 3h5v6H1zm7 0h11v2H8zm0 4h8v2H8zM1 11h5v6H1zm7 0h11v2H8zm0 4h8v2H8z" />
      : editing ? <path d="m2 14 10-10 4 4L6 18H2zm11.4-11.4 1.2-1.2a1.5 1.5 0 0 1 2.1 0l1.9 1.9a1.5 1.5 0 0 1 0 2.1l-1.2 1.2z" />
      : <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <path d="M2 6h3m5 0h8M2 14h8m5 0h3" /><circle cx="7.5" cy="6" r="2.5" /><circle cx="12.5" cy="14" r="2.5" />
      </g>}
  </svg>
}
