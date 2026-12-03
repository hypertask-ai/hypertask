declare const insideSave: unique symbol

export type GuardClient<Client> = Client & { readonly [insideSave]: true }

export type TransactionRunner<Client, Options> = {
  $transaction<T>(run: (tx: Client) => Promise<T>, options: Options): Promise<T>
}

export function guardedWrite<Client, Options, T>(
  database: TransactionRunner<Client, Options>,
  guard: (tx: GuardClient<Client>) => Promise<void>,
  write: (tx: Client) => Promise<T>,
  options: Options,
): Promise<T> {
  return database.$transaction(async (tx) => {
    await guard(tx as GuardClient<Client>)
    return write(tx)
  }, options)
}
