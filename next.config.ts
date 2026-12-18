import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  // Next 16.3 + Vercel's adapter skips next-server.js.nft.json when standalone
  // is on; Vercel ignores standalone anyway. Keep it for Docker / self-host.
  ...(process.env.VERCEL ? {} : { output: "standalone" as const }),
  turbopack: {
    root: process.cwd(),
  },
  experimental: {
    turbopackMinify: false,
  },
  // Set BURN_BUILD_NOCACHE=1 for constrained build disks: skips the webpack
  // filesystem cache (tsc is run separately via `npm run typecheck`).
  ...(process.env.BURN_BUILD_NOCACHE
    ? {
        webpack: (config: { cache?: unknown }) => {
          config.cache = false;
          return config;
        },
      }
    : {}),
};

export default nextConfig;
