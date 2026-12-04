/** @type {import('next').NextConfig} */
const nextConfig = {
  // core is plain TypeScript source in the monorepo; let Next compile it.
  transpilePackages: ["@freightops/core"],
  // Native / Node-only packages stay out of the server bundle.
  serverExternalPackages: ["@temporalio/client", "pg"],
};

export default nextConfig;
