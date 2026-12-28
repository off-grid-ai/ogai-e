const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

// The example runs the package from its source (../src) and the router from its source (../../router/src), so a
// change shows on the phone at once, with no build step. Only the example's node_modules are used, so there is one
// React Native.
const pkg = path.resolve(__dirname, '..');
const router = path.resolve(pkg, '../router');
const modules = path.resolve(__dirname, 'node_modules');
const escape = s => s.replace(/[/\-\\^$*+?.()|[\]{}]/g, '\\$&');

const config = {
  watchFolders: [pkg, router],
  resolver: {
    nodeModulesPaths: [modules],
    blockList: [
      new RegExp(`^${escape(path.join(pkg, 'node_modules'))}/.*$`),
      new RegExp(`^${escape(path.join(router, 'node_modules'))}/.*$`)
    ],
    resolveRequest: (context, name, platform) => {
      if (name === '@ogai/react-native') return { type: 'sourceFile', filePath: path.join(pkg, 'src/index.ts') };
      if (name === '@ogai/router') return { type: 'sourceFile', filePath: path.join(router, 'src/index.ts') };
      return context.resolveRequest(context, name, platform);
    }
  }
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
