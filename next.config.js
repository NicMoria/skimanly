/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Pin the project root (a stray lockfile higher up would otherwise make Next trace files from there).
  outputFileTracingRoot: __dirname,
  // The snow map's raster (scripts/build-snow-grid.mjs) is read with fs at runtime, which the tracer cannot see.
  outputFileTracingIncludes: { '/api/snowmap': ['./src/data/snowgrid/**'] },
};

module.exports = nextConfig;
