# ADR-0010: Secrets and configuration

- Status: Proposed
- Date: 2026-12-16
- Approver: —

## Decision (proposed)

- No secrets in code, prompts, logs, tests or Git. Only `.env.example` with placeholder values is committed, and `.env*` is git-ignored.
- Configuration is schema-validated at startup. The app fails fast if anything is missing.
- **Fail-safe flags:** `HRIS_PROVIDER=mock` and `AI_PROVIDER=mock` are the only accepted values until approved adapters exist. Any other value refuses to start.
- CI runs secret scanning (gitleaks or similar) on every push.
- Cloud environments use Key Vault references with managed identity, per ADR-003.

## Implementation notes (M1)

- `Secret` wrapper (`src/config/secret.ts`): the value is redacted from `toString`, `JSON.stringify` and `util.inspect`, and `reveal()` is the only way to read it.
- `SecretProvider` interface with an `EnvSecretProvider` that supports `NAME` and `NAME_FILE` (mounted secret file). A vault-backed provider waits for ADR-003.
- Config is Zod-validated at startup. Error messages name variables and never echo values. Unknown providers and `APP_ENV=prod` are refused.
- CI runs gitleaks 8.30.1, installed through the Go module checksum database, over git history and the working tree. `.gitleaks.toml` adds a rule for connection strings with embedded passwords.
