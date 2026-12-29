export function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function readWhenEnabled<T, D>(enabled: Promise<boolean>, read: () => Promise<T>, whenDisabled: () => D): Promise<T | D> {
  const [enabledResult, readResult] = await Promise.allSettled([enabled, read()]);
  return settledValue(enabledResult) ? settledValue(readResult) : whenDisabled();
}
