declare const ticketNumberBrand: unique symbol;

export type TicketNumber = number & { readonly [ticketNumberBrand]: true };

export function allocatedTicketNumber(value: number): TicketNumber {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`A ticket number is a positive integer, received ${value}`);
  }
  return value as TicketNumber;
}
