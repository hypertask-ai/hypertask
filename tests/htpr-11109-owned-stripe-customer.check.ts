import type { OwnedStripeCustomerId } from "../src/lib/ids";
import type { findTeam, generateCustomerPortalLink } from "../src/lib/subscription";

type Accept<T extends true> = T;
type Reject<T extends false> = T;
type Assignable<From, To> = [From] extends [To] ? true : false;
type PortalCustomerId = Parameters<typeof generateCustomerPortalLink>[0];
type OwnedTeam = NonNullable<Awaited<ReturnType<typeof findTeam>>>;

export type OwnedStripeCustomerContracts = [
  Reject<Assignable<string, PortalCustomerId>>,
  Reject<Assignable<string, OwnedStripeCustomerId>>,
  Accept<Assignable<NonNullable<OwnedTeam["stripe_customer_id"]>, PortalCustomerId>>,
];
