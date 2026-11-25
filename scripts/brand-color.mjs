// Suggests a brand "color" for config/brands.json from a logo (PNG or SVG).
// Usage: npm run brand-color config/logo.png
// Picks the logo's main non-grey colours and darkens any that are too light for white text on it (WCAG 4.5:1).
import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

const file = process.argv[2]
if (!file) {
  console.error('Usage: npm run brand-color <logo.png|logo.svg>')
  process.exit(1)
}

/** [r, g, b, a] pixels of an 8-bit, non-interlaced PNG. */
function pngPixels(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let pos = 8, w, h, depth, type, interlace, palette, alpha
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const kind = buf.toString('latin1', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (kind === 'IHDR') [w, h, depth, type, interlace] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8], data[9], data[12]]
    if (kind === 'PLTE') palette = data
    if (kind === 'tRNS') alpha = data
    if (kind === 'IDAT') idat.push(data)
    pos += 12 + len
  }
  if (depth !== 8 || interlace) throw new Error('only 8-bit, non-interlaced PNGs are supported; export the logo again or pass an SVG')
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  const raw = inflateSync(Buffer.concat(idat))
  const stride = w * channels
  const out = Buffer.alloc(h * stride)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x]
      const a = x >= channels ? out[y * stride + x - channels] : 0
      const b = y ? out[(y - 1) * stride + x] : 0
      const c = x >= channels && y ? out[(y - 1) * stride + x - channels] : 0
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]
      out[y * stride + x] = (v + pred) & 255
    }
  }
  const px = []
  for (let i = 0; i < out.length; i += channels) {
    if (type === 2) px.push([out[i], out[i + 1], out[i + 2], 255])
    else if (type === 6) px.push([out[i], out[i + 1], out[i + 2], out[i + 3]])
    else if (type === 3) px.push([palette[out[i] * 3], palette[out[i] * 3 + 1], palette[out[i] * 3 + 2], alpha?.[out[i]] ?? 255])
    // greyscale logos have no brand hue to find
  }
  return px
}

/** Every #rgb / #rrggbb / rgb() colour in an SVG, once per use. */
function svgPixels(text) {
  const px = []
  for (const [, hex] of text.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    const h = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
    px.push([0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(255))
  }
  for (const [, r, g, b] of text.matchAll(/rgb\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/gi)) px.push([+r, +g, +b, 255])
  return px
}

const lin = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const contrast = ([r, g, b]) => 1.05 / (0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) + 0.05)
const hex = (rgb) => '#' + rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')

const buf = readFileSync(file)
const pixels = /\.svg$/i.test(file) ? svgPixels(buf.toString('utf8')) : pngPixels(buf)

// bucket colourful, opaque pixels; skip white, black and greys (backgrounds and text)
const buckets = new Map()
for (const [r, g, b, a] of pixels) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  if (a < 128 || max - min < 40 || max < 40) continue
  const key = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4)
  const s = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
  buckets.set(key, { n: s.n + 1, r: s.r + r, g: s.g + g, b: s.b + b })
}
const picks = []
for (const s of [...buckets.values()].sort((a, b) => b.n - a.n)) {
  const rgb = [s.r / s.n, s.g / s.n, s.b / s.n]
  // skip shades of a colour already picked
  if (picks.some((p) => Math.hypot(p.rgb[0] - rgb[0], p.rgb[1] - rgb[1], p.rgb[2] - rgb[2]) < 60)) continue
  picks.push({ rgb, n: s.n })
  if (picks.length === 3) break
}
if (!picks.length) {
  console.log('No clear brand colour in this logo (it is black, white or grey). Pick one by hand, e.g. "color": "#3776f5".')
  process.exit(0)
}

console.log(`Colours in ${file}, most used first:\n`)
for (const { rgb } of picks) {
  let fixed = rgb
  while (contrast(fixed) < 4.5) fixed = fixed.map((c) => c * 0.95) // darken until white text on it is readable
  const note = fixed === rgb ? 'readable as is' : `too light (${contrast(rgb).toFixed(1)}:1), darkened from ${hex(rgb)}`
  console.log(`  "color": "${hex(fixed)}"   ${note}`)
}
console.log('\nPaste one into the brand in config/brands.json.')
