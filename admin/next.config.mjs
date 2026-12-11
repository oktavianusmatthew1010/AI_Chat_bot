/** @type {import('next').NextConfig} */
const API_ORIGIN = process.env.AICS_API_ORIGIN || 'http://127.0.0.1:3000';
// Public host of the customer chat pages (same default as components/views.tsx).
const CHAT_ORIGIN = (process.env.NEXT_PUBLIC_CHAT_ORIGIN || 'https://cs-chat.96ghq.com').replace(/\/+$/, '');

const nextConfig = {
  // A check build goes elsewhere (NEXT_DIST_DIR=.next-check npm run build):
  // building into .next swaps the files under the running prod dashboard
  // (lessons L-145).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // The Companies page used to copy chat links on THIS dashboard's host
  // (dash-chat.96ghq.com/chatbot-BayPH), which has no chat pages → 404. Links
  // already shared that way are sent on to the real chat host.
  async redirects() {
    return [{ source: '/chatbot-:company', destination: `${CHAT_ORIGIN}/chatbot-:company`, permanent: false }];
  },
  // Knowledge uploads (AI clean-up + embeddings) can run past Next's 30 s
  // default proxy timeout; the proxy then dropped the socket and the browser
  // got a 500 for an upload that actually succeeded (JAVA, 2026-12-10).
  experimental: { proxyTimeout: 300_000 },
  async rewrites() {
    // Proxy admin API to the Fastify service so the browser stays same-origin
    // (cookies work, no CORS).
    return [{ source: '/admin/api/:path*', destination: `${API_ORIGIN}/admin/api/:path*` }];
  },
};

export default nextConfig;
