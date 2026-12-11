// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { Adelanto, accountScripts, planClaim } from "adelanto-off-chain";
//
// Node-only helpers (environment, wallets per role, the deployment file) live
// behind the "adelanto-off-chain/node" subpath so they never reach a browser
// bundle.
export * from "./adelanto/index.js";
export * from "./blueprint.js";
export * from "./settings.js";
export * from "./signed-request.js";
export * from "./strict-provider.js";
