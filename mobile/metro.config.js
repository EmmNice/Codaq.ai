// Metro config for the Codaq mobile app.
//
// The app lives outside the root npm workspaces (so its React Native dependency tree never
// touches the shared package-lock.json or the web/API CI), but it reuses @codaq/core:
//   - "@codaq/core" resolves to ../packages/core through its package.json "exports"
//     ("." → dist/index.js, "./preview" → dist/preview/build.js). Run `npm run core:build` first.
//   - Bare imports made by core itself (sucrase) are resolved from this app's node_modules, so
//     the bundle is the same whether or not the repo root has been `npm install`ed.
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const coreDir = path.resolve(projectRoot, "../packages/core");
const appEntry = path.join(projectRoot, "package.json");

const config = getDefaultConfig(projectRoot);

config.watchFolders = [...(config.watchFolders ?? []), coreDir];
config.resolver.extraNodeModules = { ...(config.resolver.extraNodeModules ?? {}), "@codaq/core": coreDir };

const isBare = (name) => !name.startsWith(".") && !path.isAbsolute(name);
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (isBare(moduleName) && context.originModulePath.startsWith(coreDir + path.sep)) {
    // Resolve as if the import were written in the app, never from the repo root's node_modules.
    return context.resolveRequest({ ...context, originModulePath: appEntry }, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
