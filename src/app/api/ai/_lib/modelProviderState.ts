import type { RuntimeProvider } from "./modelProviderTypes";

export const allowanceFundedModels = new WeakMap<object, number>();

export const runtimeProviderOverrides = new WeakMap<object, RuntimeProvider>();

export const platformAnthropicFundedModels = new WeakSet<object>();
