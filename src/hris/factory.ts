import type { AppConfig } from '@hr/config';
import type { HRISProvider } from './interfaces/hris-provider';
import { MockHRISProvider, type MockHrisOptions } from './mock/mock-hris-provider';

/** Options understood by the providers. Fault/capability overrides apply to the mock only. */
export type HrisProviderOptions = MockHrisOptions;

/**
 * The only place that knows concrete HRIS providers. A real adapter is added here only
 * after an approved ADR and blocker B5 (Guide §13); configuration alone cannot enable one.
 */
const factories: Readonly<
  Record<AppConfig['providers']['hris'], (options: HrisProviderOptions) => HRISProvider>
> = {
  mock: (options) => new MockHRISProvider(options),
};

export function createHRISProvider(
  kind: AppConfig['providers']['hris'],
  options: HrisProviderOptions = {},
): HRISProvider {
  return factories[kind](options);
}
