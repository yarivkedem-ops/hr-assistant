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
