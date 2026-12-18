import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // pg is a Node-only dependency; keep it out of the bundler.
  serverExternalPackages: ["pg"],
  poweredByHeader: false,
};

export default nextConfig;
