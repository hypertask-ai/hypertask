const { definitions } = require("./flag-files.cjs");

function stubFlags(values = {}) {
  const registered = new Set(definitions().map(({ key }) => key));
  function assertRegistered(key) {
    if (!registered.has(key)) {
      throw new Error(
        `stubFlags: ${key} is not a flag in src/lib/flags/definitions. Remove the retired key and its obsolete cases, or use a registered key instead of passing a stale test.`,
      );
    }
  }
  for (const key of Object.keys(values)) assertRegistered(key);
  return {
    isFeatureEnabled: async (key, ...args) => {
      assertRegistered(key);
      if (!Object.hasOwn(values, key)) {
        throw new Error(`stubFlags: ${key} has no stub value. Add it explicitly to stubFlags({ "${key}": ... }) from tests/helpers/flags.cjs.`);
      }
      const value = values[key];
      return typeof value === "function" ? value(key, ...args) : value;
    },
  };
}

module.exports = { stubFlags };
