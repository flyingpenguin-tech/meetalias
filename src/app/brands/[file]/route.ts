import { brandImage } from '@/lib/brands-db'

/** Brand logos and icons, from the database. Only current files of existing brands resolve. */
export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  const img = await brandImage((await params).file)
  if (!img) return new Response('Not found', { status: 404 })
  return new Response(new Uint8Array(img.bytes), {
    headers: {
      'content-type': img.type,
      // the name changes with every new image, so this can be cached for good
      'cache-control': 'public, max-age=31536000, immutable',
      // an svg can carry script; never run it
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    },
  })
}
