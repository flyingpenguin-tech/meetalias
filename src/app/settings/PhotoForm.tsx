'use client'

import { startTransition, useActionState, useRef } from 'react'
import type { FormState } from '../actions'
import { Avatar } from '../Avatar'

const SIZE = 256

/** Center-crops to a square and scales to 256 px JPEG in the browser: small uploads, and no EXIF (location) data. */
async function squareJpeg(file: File): Promise<Blob> {
  const img = await createImageBitmap(file)
  const side = Math.min(img.width, img.height)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  canvas.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, SIZE, SIZE)
  return new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('encode failed'))), 'image/jpeg', 0.88))
}

export function PhotoForm({ action, name, photo, hasGooglePhoto, providerName }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>; name: string; photo: string | null; hasGooglePhoto: boolean; providerName: string
}) {
  const [s, act, pending] = useActionState(action, { errors: {}, values: {} })
  const file = useRef<HTMLInputElement>(null)
  const send = (intent: string, blob?: Blob) => {
    const fd = new FormData()
    fd.set('intent', intent)
    if (blob) fd.set('photo', blob, 'photo.jpg')
    startTransition(() => act(fd))
  }
  return (
    <div className="photo-field">
      <Avatar name={name} src={photo} size={72} />
      <div className="photo-main">
        <span className="photo-label">Photo <span className="hint">on your booking pages and next to your meetings</span></span>
        <div className="row">
          <button type="button" className="secondary" disabled={pending} onClick={() => file.current?.click()}>{photo ? 'Change photo' : 'Upload photo'}</button>
          {hasGooglePhoto && <button type="button" className="secondary" disabled={pending} onClick={() => send('google')}>Use {providerName} photo</button>}
          {photo && <button type="button" className="link-btn" disabled={pending} onClick={() => send('remove')}>Remove</button>}
          {pending && <span className="muted">Saving…</span>}
        </div>
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="Photo file"
          onChange={async (e) => {
            const f = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (f) send('upload', await squareJpeg(f).catch(() => f))
          }} />
        {s.errors.photo && <span className="error" role="alert">{s.errors.photo}</span>}
        {s.errors.form && <span className="error" role="alert">{s.errors.form}</span>}
      </div>
    </div>
  )
}
