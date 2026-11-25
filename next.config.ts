import type { NextConfig } from 'next'

const config: NextConfig = {
  output: 'standalone', // small runtime image: server.js + only the traced node_modules
  poweredByHeader: false,
  // dev only: e.g. DEV_ORIGINS=192.168.1.10 to try the dev server from a phone on the LAN
  allowedDevOrigins: process.env.DEV_ORIGINS?.split(',').filter(Boolean),
}
export default config
