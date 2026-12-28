const path = require('path');

// Link the package's native module (OgaiDevice) from the folder above, as an app that installed it from npm would.
module.exports = {
  dependencies: {
    '@ogai/react-native': { root: path.resolve(__dirname, '..') }
  }
};
