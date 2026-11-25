'use client'

import { useRef } from 'react'

type Props = React.ButtonHTMLAttributes<HTMLButtonElement> & { message: string; confirm?: string }

/** A submit button that asks first, in a modal; confirming submits its form as if this button was clicked. */
export function ConfirmButton({ message, confirm = 'Yes, continue', ...props }: Props) {
  const button = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  return (
    <>
      <button type="submit" {...props} ref={button} onClick={(e) => { e.preventDefault(); dialog.current?.showModal() }} />
      {/* a native <dialog>: focus stays inside, Esc and the backdrop close it */}
      <dialog ref={dialog} className="confirm" aria-label="Please confirm" onClick={(e) => { if (e.target === dialog.current) dialog.current.close() }}>
        <p>{message}</p>
        <div className="form-foot">
          <button type="button" className="secondary" autoFocus onClick={() => dialog.current?.close()}>Go back</button>
          <button type="button" className="danger" onClick={() => { dialog.current?.close(); button.current?.form?.requestSubmit(button.current) }}>{confirm}</button>
        </div>
      </dialog>
    </>
  )
}
