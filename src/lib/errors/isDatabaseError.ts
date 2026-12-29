export function isDatabaseError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return /^(?:PrismaClient|DriverAdapterError)/.test(error.name) || /invalid `?prisma\./i.test(error.message)
}
