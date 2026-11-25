'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { requireUser } from '@/lib/session'
import { addContact, createClient, deleteClient, removeContact, renameClient, updateContact } from '@/lib/clients'
import { NotFoundError, ValidationError } from '@/lib/errors'
import { attempt, field, idOf, type FormState } from '../form'

export async function createClientAction(_: FormState, fd: FormData): Promise<FormState> {
  const { brand } = await requireUser()
  const values = { name: field(fd, 'name') }
  const r = await attempt(values, () => createClient(brand, values.name))
  if (!('ok' in r)) return r
  redirect(`/clients/${r.ok.id}`)
}

export async function renameClientAction(rawId: number, _: FormState, fd: FormData): Promise<FormState> {
  const { brand } = await requireUser()
  const id = idOf(rawId)
  const values = { name: field(fd, 'name') }
  const r = await attempt(values, () => renameClient(brand, id, values.name))
  if (!('ok' in r)) return r
  revalidatePath(`/clients/${id}`)
  return { errors: {}, values: { ...values, saved: '1' } }
}

export async function addContactAction(rawId: number, _: FormState, fd: FormData): Promise<FormState> {
  const { brand } = await requireUser()
  const clientId = idOf(rawId)
  const values = { name: field(fd, 'name'), email: field(fd, 'email') }
  const r = await attempt(values, () => addContact(brand, clientId, values))
  if (!('ok' in r)) return r
  revalidatePath(`/clients/${clientId}`)
  return { errors: {}, values: { name: '', email: '', saved: String(Date.now()) } }
}

export async function updateContactAction(rawId: number, _: FormState, fd: FormData): Promise<FormState> {
  const { brand } = await requireUser()
  const contactId = idOf(rawId)
  const values = { name: field(fd, 'name'), email: field(fd, 'email') }
  const r = await attempt(values, () => updateContact(brand, contactId, values))
  if (!('ok' in r)) return r
  revalidatePath(`/clients/${r.ok.id}`)
  return { errors: {}, values: { ...values, saved: '1' } }
}

export async function removeContactAction(rawId: number) {
  const { brand } = await requireUser()
  try {
    const c = await removeContact(brand, idOf(rawId))
    revalidatePath(`/clients/${c.id}`)
  } catch (e) {
    if (!(e instanceof NotFoundError)) throw e // already removed (a second click): the page just shows the list as it is
  }
}

export async function deleteClientAction(rawId: number) {
  const { brand } = await requireUser()
  await deleteClient(brand, idOf(rawId))
  revalidatePath('/clients')
  redirect('/clients')
}

/** Staff confirm an online booker as a real contact of the client they were matched to. */
export async function confirmBookerAction(rawId: number, fd: FormData) {
  const { brand } = await requireUser()
  const clientId = idOf(rawId)
  try {
    await addContact(brand, clientId, { name: field(fd, 'name'), email: field(fd, 'email') })
  } catch (e) {
    if (!(e instanceof ValidationError)) throw e // already a contact somewhere: nothing to confirm
  }
  revalidatePath(`/clients/${clientId}`)
}
