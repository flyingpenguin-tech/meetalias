import { toId } from '@/lib/errors'
import { getPhoto } from '@/lib/photo'

// Public: hosts' photos appear on their public booking pages.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = toId((await params).id)
  const p = id && (await getPhoto(id))
  if (!p) return new Response('Not found', { status: 404 })
  // versioned URLs (?v=) change with every new photo, so they can be cached for good
  const versioned = new URL(req.url).searchParams.get('v') === String(p.version)
  return new Response(new Uint8Array(p.bytes), {
    headers: {
      'content-type': p.type,
      'cache-control': versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    },
  })
}
