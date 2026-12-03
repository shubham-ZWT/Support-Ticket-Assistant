import type { NextConfig } from "next";

/**
 * Extra addresses people reach the panel on, besides localhost: a dev tunnel, a staging domain, the production domain.
 * Full origins, comma separated, e.g. PANEL_ALLOWED_ORIGINS=https://abc-3000.devtunnels.ms,https://panel.example.com
 * The same list lets those origins sign in (see sameOrigin in src/lib/server/auth.ts).
 */
const allowedOrigins = (process.env.PANEL_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

const hostnameOf = (origin: string) => {
  try {
    return new URL(origin).hostname;
  } catch {
    return origin; // already a bare hostname
  }
};

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Development only: without this, Next.js refuses the dev server's scripts and live-reload socket to any other hostname,
  // so a page opened through a tunnel loads but never becomes interactive.
  allowedDevOrigins: allowedOrigins.map(hostnameOf),
};

export default config;
