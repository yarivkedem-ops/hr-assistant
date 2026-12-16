import type { AppConfig } from '@hr/config';
import type { AIProvider } from './interfaces/ai-provider';
import { MockAIProvider } from './mock/mock-ai-provider';

/**
 * The only place that knows concrete AI providers. A real vendor is added here only
 * after an approved ADR (Guide §13); configuration alone cannot enable one.
 */
const factories: Readonly<Record<AppConfig['providers']['ai'], () => AIProvider>> = {
  mock: () => new MockAIProvider(),
};

export function createAIProvider(kind: AppConfig['providers']['ai']): AIProvider {
  return factories[kind]();
}
