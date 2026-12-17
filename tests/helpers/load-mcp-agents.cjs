const { loadModule } = require("./loadModule.cjs");

module.exports = loadModule("src/lib/mcp/agents.ts", { "@/lib/prisma": { __esModule: true, default: {} } });
