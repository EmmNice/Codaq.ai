import type { NextConfig } from "next";

/**
 * Static export: the whole site is plain files served from S3 + CloudFront (fast, cheap, no
 * servers). All dynamic data comes from the Codaq API. Security headers are set by CloudFront.
 */
const nextConfig: NextConfig = {
  output: "export",
  reactStrictMode: true,
  poweredByHeader: false,
  trailingSlash: false,
  images: { unoptimized: true },
  transpilePackages: ["@codaq/core", "@codaq/ui"],
};

export default nextConfig;
