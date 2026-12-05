import type { Refusal } from './refusal'

export class ServerError extends Error {}

export class RefusalError extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.message)
    this.name = 'RefusalError'
  }
}
