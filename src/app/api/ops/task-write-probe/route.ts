import { checkMcpRateLimit, validateMcpAuth } from '@/lib/mcp/auth'
import { ensureTaskWriteProbeFixture, runTaskWriteProbe } from '@/lib/taskCardActions/writeProbe'
import { createTaskWriteProbeHandler, createTaskWriteProbeProvisionHandler } from '@/lib/mcp/taskWriteProbe/probeHandler'

export const dynamic = 'force-dynamic'

export const GET = createTaskWriteProbeHandler({
  checkRateLimit: checkMcpRateLimit,
  validateAuth: validateMcpAuth,
  runProbe: runTaskWriteProbe,
})

export const POST = createTaskWriteProbeProvisionHandler({
  checkRateLimit: checkMcpRateLimit,
  validateAuth: validateMcpAuth,
  ensureFixture: ensureTaskWriteProbeFixture,
})
