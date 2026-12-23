/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Pin the project root (a stray lockfile higher up would otherwise make Next trace files from there).
  outputFileTracingRoot: __dirname,
  // Read with fs at runtime, which the tracer cannot see: the snow map's raster (scripts/build-snow-grid.mjs) and the
  // tours' route files (/api/ratings: how far up a Not today tour is still Be careful).
  outputFileTracingIncludes: {
    '/api/snowmap': ['./src/data/snowgrid/**'],
    '/api/ratings': ['./public/data/tours/st-*.json'],
  },
};

module.exports = nextConfig;
