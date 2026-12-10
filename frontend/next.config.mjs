import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** @type {import("next").NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Linting is not part of this component's build.
  eslint: { ignoreDuringBuilds: true },
  // adelanto-off-chain is linked from ../off-chain.
  outputFileTracingRoot: path.join(here, ".."),
  webpack(config) {
    // adelanto-off-chain is a symlink to ../off-chain, whose own node_modules
    // hold another copy of @meshsdk/core. Resolve every bare import from this
    // app's node_modules first, so the browser bundle has one Mesh (the
    // off-chain package checks `instanceof KoiosProvider`).
    config.resolve.modules = [path.join(here, "node_modules"), ...(config.resolve.modules ?? ["node_modules"])];
    config.experiments = { ...config.experiments, asyncWebAssembly: true, layers: true };
    return config;
  },
};

export default nextConfig;
