import type { NextConfig } from "next";

/**
 * Static export: the console is plain files, so it can be hosted on any provider
 * (S3/CloudFront, Vercel, Netlify, Cloudflare Pages, an internal nginx…).
 * Security headers are set by the host — see apps/console/README.md.
 */
const nextConfig: NextConfig = {
  output: "export",
  reactStrictMode: true,
  poweredByHeader: false,
  images: { unoptimized: true },
  transpilePackages: ["@codaq/core", "@codaq/ui"],
};

export default nextConfig;
