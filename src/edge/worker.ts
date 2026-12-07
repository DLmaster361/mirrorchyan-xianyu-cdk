import { handleGateway } from './gateway'

declare const __STATIC_ASSETS__: Record<string, { type: string; body: string }>
declare function addEventListener(type: 'fetch', listener: (event: { request: Request; respondWith(response: Promise<Response>): void }) => void): void

export async function handleRequest(request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (url.pathname.startsWith('/bridge/')) return handleGateway(request)
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 })
  const asset = __STATIC_ASSETS__[url.pathname === '/' ? '/index.html' : url.pathname]
  if (!asset) return new Response('Not found', { status: 404 })
  const binary = atob(asset.body)
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
  return new Response(request.method === 'HEAD' ? null : bytes, {
    headers: {
      'Content-Type': asset.type,
      'Cache-Control': url.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'self'; form-action 'none'",
    },
  })
}

addEventListener('fetch', event => event.respondWith(handleRequest(event.request)))
