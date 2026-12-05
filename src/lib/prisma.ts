


import { PrismaClient } from '@prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { isApiKeyAuthLookup, withApiKeyExpiryGuard } from '@/lib/apiKeyExpiry'
import { trackPrismaQuery } from '@/lib/queryCountTracker'
import { createMcpTimingPool, mcpDbTimings } from '@/lib/mcp/dbTiming'
import { normalizeDbConnectionString } from '@/lib/dbConnectionString'
import { TASK_SAVE_LIMIT_MS } from '@/lib/tasks/saveLimit'
import { guardSoftDeleteRead } from '@/lib/db/softDeleteReads'

const RELATION_OPS = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "create",
  "update",
  "upsert",
  "delete",
])

const prismaClientSingleton = () => {
  const adapter = new PrismaPg(createMcpTimingPool({
    connectionString: normalizeDbConnectionString(process.env.DATABASE_URL),
    idleTimeoutMillis: 5 * 60_000,
    keepAlive: true,
    connectionTimeoutMillis: TASK_SAVE_LIMIT_MS,
  }), { disposeExternalPool: true })
  const client = new PrismaClient({ adapter }).$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        const operationArgs = args as {
          where: Record<string, unknown>
          include?: unknown
          select?: unknown
          relationLoadStrategy?: string
        }
        if (model) trackPrismaQuery(model)
        if (isApiKeyAuthLookup(model, operation, args)) {
          operationArgs.where = withApiKeyExpiryGuard(operationArgs.where)
        }
        if (
          RELATION_OPS.has(operation) &&
          args &&
          typeof args === "object" &&
          (operationArgs.include || operationArgs.select) &&
          operationArgs.relationLoadStrategy === undefined
        ) {
          operationArgs.relationLoadStrategy = "query"
        }
        const timed = async (nextArgs?: unknown) => {
          const store = mcpDbTimings.getStore()
          if (!store) return query(nextArgs as Parameters<typeof query>[0])
          const started = performance.now()
          store.queries++
          try {
            return await query(nextArgs as Parameters<typeof query>[0])
          } finally {
            const ms = performance.now() - started
            store.queryMs += ms
            if (!store.maxOperation || ms > store.maxMs) {
              store.maxMs = ms
              store.maxOperation = `${model ?? 'Prisma'}.${operation}`
            }
          }
        }
        return guardSoftDeleteRead({ model, operation, args, query: timed }) as ReturnType<typeof query>
      },
    },
  })
  return client as unknown as PrismaClient
}

declare global {
  var prismaGlobal: undefined | ReturnType<typeof prismaClientSingleton>
}

const prisma = globalThis.prismaGlobal ?? prismaClientSingleton()

if (process.env.NODE_ENV !== 'production') globalThis.prismaGlobal = prisma

export default prisma