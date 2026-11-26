import type { NextConfig } from 'next'

const api = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4100').replace(/\/$/, '')

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
]

const config: NextConfig = {
  transpilePackages: ['@floorline/domain', '@floorline/g2-ui'],
  poweredByHeader: false,
  // The API stays on its own origin; the browser talks to it through this same-origin proxy so session cookies
  // are first-party. WebSockets connect to the API origin directly with a short-lived ticket.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api}/:path*` }]
  },
  async headers() {
    return [
      {
        source: '/((?!tg).*)',
        headers: [...securityHeaders, { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }],
      },
      {
        // Telegram Web hosts Mini Apps in an iframe; native Telegram clients use a WebView.
        source: '/tg/:path*',
        headers: [
          ...securityHeaders,
          {
            key: 'Content-Security-Policy',
            value: 'frame-ancestors https://web.telegram.org https://*.telegram.org',
          },
        ],
      },
      {
        source: '/tg',
        headers: [
          ...securityHeaders,
          {
            key: 'Content-Security-Policy',
            value: 'frame-ancestors https://web.telegram.org https://*.telegram.org',
          },
        ],
      },
    ]
  },
}

export default config
