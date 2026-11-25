'use client'

import { useEffect, useState } from 'react'

/** `auto`: copies once on the first render too (an instant meeting's link); best effort, the browser may refuse. */
export function CopyLink({ url, label = 'Copy link', auto }: { url: string; label?: string; auto?: boolean }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (auto) navigator.clipboard.writeText(url).then(() => setCopied(true), () => {})
  }, [auto, url])
  return (
    <button
      type="button"
      className="secondary"
      onClick={async () => {
        await navigator.clipboard.writeText(url)
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      }}
    >
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </button>
  )
}

/** A value to paste somewhere else (a redirect URI, a scope): click anywhere on it to copy. */
export function CopyValue({ value, chip }: { value: string; chip?: boolean }) {
  const [copied, setCopied] = useState(false)
  return (
    <button type="button" className={chip ? 'copy-value chip' : 'copy-value'} aria-label={`Copy ${value}`}
      onClick={async () => {
        await navigator.clipboard.writeText(value)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}>
      <code>{value}</code>
      <span className="copy-hint" aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
    </button>
  )
}
