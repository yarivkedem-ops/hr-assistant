import { readFileSync } from 'node:fs';
import { Secret } from './secret';

/**
 * Source of secret values. Vendor-neutral by design (ADR-010):
 * - EnvSecretProvider: dev/test. Reads `NAME` or, preferably, `NAME_FILE`
 *   (a path to a mounted secret file — Docker/Kubernetes/Container Apps convention).
 * - A cloud vault provider (e.g. Key Vault with managed identity) is added only
 *   after ADR-003 is approved; nothing here assumes one.
 */
export interface SecretProvider {
  /** Returns the secret, or undefined when it is not configured. */
  get(name: string): Secret | undefined;
}

export class SecretConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretConfigError';
  }
}

export class EnvSecretProvider implements SecretProvider {
  readonly #env: NodeJS.ProcessEnv;
  readonly #readFile: (path: string) => string;

  constructor(
    env: NodeJS.ProcessEnv = process.env,
    readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
  ) {
    this.#env = env;
    this.#readFile = readFile;
  }

  get(name: string): Secret | undefined {
    const filePath = this.#env[`${name}_FILE`];
    const direct = this.#env[name];
    if (filePath !== undefined && direct !== undefined) {
      throw new SecretConfigError(`Set only one of ${name} or ${name}_FILE`);
    }
    if (filePath !== undefined) {
      let content: string;
      try {
        content = this.#readFile(filePath).trim();
      } catch {
        // Do not echo the path's content or OS error details.
        throw new SecretConfigError(`Could not read secret file for ${name}`);
      }
      if (content === '') throw new SecretConfigError(`Secret file for ${name} is empty`);
      return new Secret(content);
    }
    if (direct === undefined || direct === '') return undefined;
    return new Secret(direct);
  }
}
