# Security

This document describes the controls implemented in Phase 1 and the operator responsibilities that
go with them.

## Authentication

| Control | Implementation |
| --- | --- |
| Password hashing | Argon2id (19 MiB memory, 2 iterations; OWASP baseline). Login with an unknown email still verifies against a dummy hash, so timing does not reveal accounts. |
| Access tokens | HS256 JWT, 15 minutes, issuer/audience checked. Carries user id, session family id and platform role only. Kept in memory by the web app (only the selected organization id is persisted in `localStorage`); a reload restores the session through the refresh cookie. |
| Refresh tokens | 256-bit opaque tokens in an `httpOnly`, `SameSite=Strict`, `Path=/v1/auth` cookie (`Secure` in production). Stored as SHA-256 hashes. |
| Rotation & reuse detection | Every refresh issues a new token. Replaying a rotated token more than 10 s later (beyond a benign multi-tab race) revokes the whole session family and blocks its access tokens immediately (Redis). Audit-logged as `auth.refresh_token_reuse_detected`. |
| CSRF | Cookie-authenticated endpoints (`/v1/auth/refresh`, `/v1/auth/logout`) require `X-Requested-With: xy-web`, which cross-site forms cannot send and which CORS preflight blocks for other origins. All other endpoints use bearer tokens, not cookies. |
| Password change | Revokes all other sessions. |
| Rate limits | Redis-backed: auth endpoints per IP (`RATE_LIMIT_AUTH_PER_MINUTE`), everything else per API key / user / IP (`RATE_LIMIT_API_PER_MINUTE`). |

## API keys

- Format `xyai_sk_` + 32 random bytes (base64url). Shown once at creation.
- Stored as HMAC-SHA256 with `API_KEY_PEPPER`; a database leak alone does not allow brute-forcing keys.
- Bound to one organization; scoped (`chat`, `embeddings`, `models:read`, `translate`,
  `ai_translate`), optionally expiring, revocable and rotatable. Dashboard-only routes reject API
  keys. A `translate` key can only use MT: `engine: "auto"` never falls back to an LLM for it.

## Tenant isolation

- The organization header only selects an organization; membership and role are loaded from the
  database on every request.
- Every query on tenant data filters by `organization_id`; conversations are additionally private to
  their owner within an organization.
- Cross-tenant identifiers return 404 (no existence oracle).
- Platform super admins have **no implicit access** to organization conversations or data; they manage
  platform providers, models and monitoring. To act inside an organization they must be a member.
- Phase 2 vector search will filter by `organization_id` inside the SQL query (see DATABASE.md).

Integration tests (`apps/api/src/test/tenancy.int.test.ts`) cover cross-org reads/writes, foreign
organization headers, intra-org conversation privacy, super-admin non-access, model visibility, RBAC and
API key scopes.

## Authorization (RBAC)

Roles: `OWNER`, `ADMIN`, `DEVELOPER`, `AGENT_MANAGER`, `MEMBER`, `VIEWER`, defined with their permissions in
[`packages/permissions`](../packages/permissions/src/index.ts). Guard rails: only owners grant or
revoke ownership; admins cannot modify owners or other admins; the last owner cannot be removed or
demoted.

## Secrets at rest

Provider API keys and custom headers are encrypted with AES-256-GCM using a keyring
(`ENCRYPTION_KEYS=k2:<new>,k1:<old>`): new data uses the first key, old data stays readable.
API responses only ever include a 4-character hint.

**Rotation**: prepend a new key, deploy, re-save providers (or run a re-encryption job when
added), then remove the old key once nothing references it.

## Outbound requests (SSRF)

Organization-scoped providers may only target `https://` URLs on public addresses. The check runs at
creation time and again at connection time through a guarded DNS lookup (defeats DNS rebinding to
`169.254.169.254`, `10.0.0.0/8`, `localhost`, Docker service names, etc.). Platform providers
(super admin only) may use internal URLs such as `http://ollama:11434`. `ALLOW_PRIVATE_PROVIDER_URLS`
lifts the restriction for organization providers; keep it `false` in production.

Translation job callbacks follow the same rule: `callback_url` and the organization webhook URL
must be public `https://` addresses. The check runs when the URL is saved and again, through the
guarded lookup, at delivery. Redirects are not followed. `ALLOW_PRIVATE_WEBHOOK_URLS` is for
development only. Callbacks are signed with HMAC-SHA256 (`XY-Signature`, timestamped). Signing
secrets are encrypted at rest; only a hint is shown after saving.

## Data egress policy

Organizations start with `allowExternalProviders = false`: only self-hosted models can be used, and
external models are also excluded from fallback chains, so a self-hosted failure never silently sends a
prompt to a third party. Enabling external providers is an explicit, audit-logged setting change.

## Network exposure

- Only Nginx publishes a port. Postgres, Redis and Ollama bind to `127.0.0.1` on the host (for
  administration over SSH) and to the internal Docker network.
- **Never expose Ollama publicly**: it has no authentication.
- **Never expose the MT service (`translate`) publicly** either. It has no tenancy, and model
  installs and deletes are only protected by the optional `MT_API_TOKEN`. Set that token, and the
  same value as `TRANSLATE_API_TOKEN` in the API and worker, as defence in depth on the internal
  network.
- Redis requires a password; Postgres uses a generated password.

## Model licenses

MT models start disabled. Enabling one requires a super admin's recorded license acknowledgement
(user and time are stored, and the action is audited). Non-commercial licenses (for example
CC-BY-NC-4.0 for NLLB) are refused unless `ALLOW_NON_COMMERCIAL_MT_MODELS=true`. A license change
found on resync clears the acknowledgement and disables the model.

## Audit log

Security-relevant actions are recorded per organization (and platform-wide with a null organization):
logins and failures, session reuse detection, member and role changes, invitations, API key
create/rotate/revoke, provider and model changes, settings changes, Ollama operations, retention purges,
MT model installs, license acknowledgements, enable/disable and deletes, translation route and
settings changes, glossary and translation-memory imports.

## Operator checklist (production)

- [ ] Generate unique `JWT_SECRET`, `API_KEY_PEPPER`, `ENCRYPTION_KEYS`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD` (≥ 32 random bytes).
- [ ] Serve over HTTPS and keep `COOKIE_SECURE=true`.
- [ ] Set `CORS_ORIGINS` and `PUBLIC_APP_URL` to the real origin.
- [ ] Keep `ALLOW_PRIVATE_PROVIDER_URLS=false`; decide on `ALLOW_SIGNUP` (default `false` in compose).
- [ ] Confirm Ollama, Postgres and Redis ports are not reachable from the internet (`ss -tlnp`, firewall).
- [ ] Configure database backups and test a restore.
- [ ] Remove `BOOTSTRAP_ADMIN_PASSWORD` from the environment after the first boot.
- [ ] Set `TRANSLATE_API_TOKEN` / `MT_API_TOKEN`; confirm the `translate` service has no domain or public port.
- [ ] Keep `ALLOW_NON_COMMERCIAL_MT_MODELS=false` and `ALLOW_PRIVATE_WEBHOOK_URLS=false` unless you know why not.
- [ ] Review each MT model's license on its model card before acknowledging it.

## Reporting

Report vulnerabilities privately to the maintainers; do not open public issues for security problems.
