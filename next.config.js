/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Pin the project root (a stray lockfile higher up would otherwise make Next trace files from there).
  outputFileTracingRoot: __dirname,
};

module.exports = nextConfig;
