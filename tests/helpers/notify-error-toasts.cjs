const { loadModule } = require("./loadModule.cjs");

const { classifyUserError } = loadModule("src/lib/errors/userError.ts", {
  "react-hot-toast": { default: { error() {} } },
  "@/lib/telemetry/reportClientError": { reportClientError() {} },
});

const notifyInto = (toasts) => (error, options) => {
  toasts.push(classifyUserError(error, options).userMessage);
};

module.exports = { notifyInto };
