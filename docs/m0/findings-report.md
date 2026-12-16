# M0 — Discovery Findings Report

Date: 2026-12-16 · Status: **Draft for approval** · Sources: HR Assistant PRD v1.1 (incl. v1.1 addendum), Claude Code Development Guide v1.0

## 1. Repository

| Item                                                  | Finding                                                                           |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| Remote                                                | `yarivkedem-ops/hr-assistant` — empty (no branches, no commits) at discovery time |
| Working branch                                        | `claude/bold-bohr-yjp7tm`                                                         |
| Existing code / project instructions (CLAUDE.md etc.) | None. Nothing to preserve or overwrite.                                           |

## 2. Development environment (this cloud container — not the company environment)

| Tool             | Available                                   | Notes                                                      |
| ---------------- | ------------------------------------------- | ---------------------------------------------------------- |
| Node.js / npm    | v22.23.5 / 10.9.9                           | Suitable for a TypeScript stack                            |
| .NET SDK         | **Not installed**                           | Installable, but not present today                         |
| Python           | 3.13                                        | Tooling only                                               |
| Docker           | 29.x                                        | Can run PostgreSQL locally for dev/test                    |
| git / gh         | yes                                         |                                                            |
| Outbound network | Restricted to GitHub and package registries | **No access** to Microsoft Graph, Entra, Azure or any HRIS |

## 3. Company environment — NOT verified (nothing assumed)

| Item                                                                                | Status                       |
| ----------------------------------------------------------------------------------- | ---------------------------- |
| Microsoft Entra tenant ID, app registration                                         | Unknown                      |
| Azure subscription, region, networking (VNet/Private Endpoint)                      | Unknown                      |
| Teams licensing, custom-app policy, org catalog access                              | Unknown                      |
| Dataverse / SharePoint availability and licensing                                   | Unknown                      |
| Graph permissions / admin consent process                                           | Unknown                      |
| CI/CD platform standard (assumed GitHub Actions only because the repo is on GitHub) | To confirm                   |
| HRIS vendor, product, version, modules, API, sandbox                                | Unknown (confirmed to exist) |
| AI provider / model                                                                 | Not selected by design       |

## 4. Document reconciliation

| Conflict                                                                                         | Resolution (per documents' own precedence rules)                                                                                                                              |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PRD v1.0 body names Dataverse / SharePoint Lists as data store                                   | v1.1 addendum overrides: **HRIS is source of truth**; local store holds only workflow state, correlation IDs, queues and audit                                                |
| PRD v1.0 names Azure OpenAI                                                                      | v1.1 addendum overrides: provider-neutral `IAIProvider`, Mock provider only                                                                                                   |
| Repository layouts differ (PRD §16 vs Guide §4)                                                  | Guide §4 used                                                                                                                                                                 |
| Milestone numbering differs (PRD §15 / addendum §8 vs Guide §12)                                 | Guide M0–M8 used; addendum read-only-first principle preserved inside M3/M4                                                                                                   |
| Leave approval: local approval path (Guide §8) vs "no competing approval system" (addendum §3.7) | MVP runs a **simulated** approval path inside Mock HRIS only; when a real HRIS exists, approval follows the HRIS capability (API or deep link). Captured in ADR-006 / ADR-012 |

## 5. Implications

1. All HR data in M1–M8 is synthetic and marked `is_mock=true`; the UI shows _DEMO DATA — NOT CONNECTED TO COMPANY HR SYSTEM_.
2. Entra token validation will be implemented to spec and tested against **locally signed synthetic tokens** (test JWKS). Verification against a real tenant is a later gated step.
3. No Teams app can be sideloaded or tested end-to-end in Teams from this environment; M5 will ship the manifest, cards and bot handlers with local emulation tests.
