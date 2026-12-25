/** @type {import('next').NextConfig} */
const nextConfig = {
  // The API route reads data/snapshots/*.json at runtime, so Vercel must bundle them.
  outputFileTracingIncludes: {
    "/api/shortlist": ["./data/snapshots/*.json"],
  },
};

export default nextConfig;
