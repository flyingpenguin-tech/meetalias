import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { getPhoto, googlePhotoSource, photoFromGoogle, removePhoto, savePhoto, sniffImage } from '@/lib/photo'
import { upsertUser } from '@/lib/session'
import { createMeeting, loadMeeting } from '@/lib/meetings'
import { input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe('profile photos', () => {
  it('a removed person’s photo is not served; restoring brings it back', async () => {
    const { removeUser, restoreUser } = await import('@/lib/session')
    const u = await makeUser('ana@hooli.test')
    await savePhoto(u.id, JPEG)
    const { meeting } = await createMeeting(u, input())
    await removeUser(u.id)
    expect(await getPhoto(u.id)).toBeNull()
    expect((await loadMeeting(meeting.id))!.organizerPhotoVersion).toBeNull() // initials, not a broken image
    await restoreUser(u.id)
    expect(await getPhoto(u.id)).toMatchObject({ type: 'image/jpeg' })
  })

  it('recognises images by their bytes, not their name', () => {
    expect(sniffImage(JPEG)).toBe('image/jpeg')
    expect(sniffImage(PNG)).toBe('image/png')
    expect(sniffImage(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp')
    expect(sniffImage(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull()
    expect(sniffImage(new TextEncoder().encode('GIF89a'))).toBeNull()
  })

  it('saves, versions and removes a photo; refuses non-images and big files', async () => {
    const u = await makeUser('ana@hooli.test')
    await savePhoto(u.id, JPEG)
    expect(await getPhoto(u.id)).toMatchObject({ type: 'image/jpeg', version: 1 })
    await savePhoto(u.id, PNG)
    expect(await getPhoto(u.id)).toMatchObject({ type: 'image/png', version: 2 })
    await expect(savePhoto(u.id, new TextEncoder().encode('<svg/>'))).rejects.toMatchObject({ fields: { photo: expect.any(String) } })
    await expect(savePhoto(u.id, new Uint8Array(300 * 1024).fill(0xff))).rejects.toMatchObject({ fields: { photo: /too large/ } })
    await removePhoto(u.id)
    expect(await getPhoto(u.id)).toBeNull()
  })

  it('only fetches Google photos from googleusercontent.com, at 256 px', async () => {
    expect(googlePhotoSource('https://lh3.googleusercontent.com/a/abc=s96-c')).toBe('https://lh3.googleusercontent.com/a/abc=s256-c')
    expect(googlePhotoSource('https://evil.example/a.jpg')).toBeNull()
    expect(googlePhotoSource('https://googleusercontent.com.evil.example/a')).toBeNull()
    expect(googlePhotoSource('http://lh3.googleusercontent.com/a')).toBeNull()
    expect(googlePhotoSource(null)).toBeNull()

    const { id } = await upsertUser('bo@hooli.test', 'Bo', 'x', 'https://lh3.googleusercontent.com/a/bo=s96-c')
    const asked: string[] = []
    const fetcher = (async (url: string) => (asked.push(url), new Response(JPEG))) as unknown as typeof fetch
    await photoFromGoogle(id, fetcher)
    expect(asked).toEqual(['https://lh3.googleusercontent.com/a/bo=s256-c'])
    expect(await getPhoto(id)).toMatchObject({ type: 'image/jpeg' })

    const { id: noPic } = await upsertUser('cy@hooli.test', 'Cy', 'x', null)
    await expect(photoFromGoogle(noPic, fetcher)).rejects.toMatchObject({ fields: { photo: /no photo/ } })
  })
})
