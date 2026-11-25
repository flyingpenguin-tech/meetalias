/** A photo when there is one, else initials in a circle; the colour is derived from the name so it stays the same everywhere. */
export function Avatar({ name, size = 40, src }: { name: string; size?: number; src?: string | null }) {
  if (src) return <img className="avatar photo" src={src} alt="" width={size} height={size} />
  const initials = name.split(/[\s@.\-_]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?'
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360
  return (
    <span className="avatar" aria-hidden="true"
      style={{ width: size, height: size, fontSize: size * 0.38, background: `linear-gradient(135deg, hsl(${h} 70% 52%), hsl(${(h + 40) % 360} 65% 40%))` }}>
      {initials}
    </span>
  )
}
