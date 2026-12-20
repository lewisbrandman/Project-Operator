import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // pg is a Node-only dependency; keep it out of the bundler.
  serverExternalPackages: ["pg"],
  poweredByHeader: false,
  // Trading was renamed Hub.
  async redirects() {
    return [{ source: "/trading", destination: "/hub", permanent: true }];
  },
};

export default nextConfig;
