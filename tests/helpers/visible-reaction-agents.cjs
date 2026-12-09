const { loadModule } = require('./loadModule.cjs')

function loadVisibleReactionAgentsModule(requireStub) {
  return loadModule('src/lib/mcp/comments/visibleReactionAgents.ts', {
    '@/lib/prisma': requireStub('@/lib/prisma'),
    '@/lib/mcp/agents': requireStub('@/lib/mcp/agents'),
  })
}

module.exports = { loadVisibleReactionAgentsModule }
