'use client'

// The app's three ways to show a form, so every add/edit looks and behaves the same:
// ListRow (a thing in a list; Edit opens its form inline), AddPanel ("Add …" under a list) and Popover (page actions).
// Each closes itself when the form inside reports a successful save via useCloseOnSave.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { FormState } from './actions'

const Close = createContext<(() => void) | null>(null)

/** Call in a form: closes the surrounding ListRow/AddPanel/Popover after a save without errors. */
export function useCloseOnSave(s: FormState) {
  const close = useContext(Close)
  useEffect(() => {
    if (s.values.saved && !Object.keys(s.errors).length) close?.()
  }, [s, close])
}

function PanelHead({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="panel-head">
      <strong>{title}</strong>
      <button type="button" className="icon" aria-label="Close" onClick={onClose}>✕</button>
    </div>
  )
}

/** One item in a `.list`: leading avatar/marker, title, details line, actions; Edit opens `children` below. */
export function ListRow({ leading, title, meta, actions, children, editLabel = 'Edit', className = '', label, defaultOpen = false }: {
  leading?: React.ReactNode
  title: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  children?: React.ReactNode
  editLabel?: string
  className?: string
  /** Names the Edit button for screen readers, e.g. "Edit Wile". */
  label?: string
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const close = useCallback(() => setOpen(false), [])
  return (
    <li className={`list-row ${className}`}>
      <div className="list-line">
        {leading}
        <div className="list-main">
          <strong>{title}</strong>
          {meta && <span className="muted">{meta}</span>}
        </div>
        <div className="list-actions">
          {actions}
          {children && (
            <button type="button" className="secondary" aria-expanded={open} aria-label={label && `${open ? 'Close' : editLabel} ${label}`} onClick={() => setOpen(!open)}>
              {open ? 'Close' : editLabel}
            </button>
          )}
        </div>
      </div>
      {open && <div className="list-edit"><Close.Provider value={close}>{children}</Close.Provider></div>}
    </li>
  )
}

/** "Add …" button that opens a titled card with the form. */
export function AddPanel({ label, title, children }: { label: string; title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  if (!open) return <button type="button" className="secondary add-btn" onClick={() => setOpen(true)}>{label}</button>
  return (
    <div className="panel">
      <PanelHead title={title} onClose={close} />
      <Close.Provider value={close}>{children}</Close.Provider>
    </div>
  )
}

/** A page action that opens a small titled card (a bottom sheet on phones). */
export function Popover({ label, title, summaryClass = 'link', children }: { label: string; title: string; summaryClass?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null)
  const close = useCallback(() => ref.current?.removeAttribute('open'), [])
  return (
    <details className="pop" ref={ref}>
      <summary className={summaryClass}>{label}</summary>
      <div className="card pop-body">
        <PanelHead title={title} onClose={close} />
        <Close.Provider value={close}>{children}</Close.Provider>
      </div>
    </details>
  )
}
