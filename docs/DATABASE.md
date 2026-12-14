# Database

PostgreSQL 17 with the `vector` (pgvector) and `pg_trgm` extensions. The schema lives in
[`packages/database/prisma/schema.prisma`](../packages/database/prisma/schema.prisma); migrations in
`packages/database/prisma/migrations`.

## Conventions

- Primary keys are UUIDv7 (`uuid(7)`): time-ordered, so inserts stay index-friendly and IDs sort by
  creation time.
- Tables and columns are `snake_case`; timestamps are `timestamptz(3)`.
- Every tenant-owned row carries `organization_id` (denormalized onto child rows such as `messages`
  and `ai_models`) so tenant filters never depend on a join being written correctly.
- Secrets are never stored in plaintext: passwords (Argon2id), refresh/invitation tokens (SHA-256),
  API keys (HMAC-SHA256 with a server pepper), provider credentials (AES-256-GCM, key-versioned).
- `organizations.is_seed_data` marks development seed data (the seed refuses to run in production,
  and seed names are prefixed `[DEV]`).

## Entity relationships (Phase 1)

```mermaid
erDiagram
  users ||--o{ organization_members : "belongs to"
  organizations ||--o{ organization_members : has
  organizations ||--o{ invitations : has
  users ||--o{ refresh_tokens : has
  organizations ||--o{ ai_providers : "owns (null = platform)"
  ai_providers ||--o{ ai_models : offers
  organizations ||--o{ conversations : has
  users ||--o{ conversations : owns
  conversations ||--o{ messages : contains
  ai_models ||--o{ messages : generated
  organizations ||--o{ api_keys : has
  organizations ||--o{ usage_records : accrues
  api_keys ||--o{ usage_records : "attributed to"
  ai_models ||--o{ usage_records : "attributed to"
  organizations ||--o{ audit_logs : has
  users ||--o{ audit_logs : "acted"

  users {
    uuid id PK
    text email UK "lowercased"
    text password_hash
    enum platform_role "USER | SUPER_ADMIN"
    enum status "ACTIVE | DISABLED"
    uuid last_active_organization_id
  }
  organizations {
    uuid id PK
    text name
    text slug UK
    bool allow_external_providers "default false"
    uuid default_model_id FK
    int conversation_retention_days "null = keep"
    bool is_seed_data
  }
  organization_members {
    uuid id PK
    uuid organization_id FK
    uuid user_id FK
    enum role "OWNER | ADMIN | DEVELOPER | AGENT_MANAGER | MEMBER | VIEWER"
  }
  invitations {
    uuid id PK
    uuid organization_id FK
    text email
    enum role
    text token_hash UK
    timestamptz expires_at
  }
  refresh_tokens {
    uuid id PK
    uuid user_id FK
    uuid family_id "session"
    text token_hash UK
    timestamptz rotated_at
    timestamptz revoked_at
  }
  ai_providers {
    uuid id PK
    uuid organization_id FK "null = platform"
    enum type "OLLAMA | OPENAI | ANTHROPIC | GEMINI | OPENAI_COMPATIBLE | ..."
    text base_url
    text encrypted_api_key
    bool is_self_hosted
    bool uses_host_pool
    int max_concurrency
    enum health_status
  }
  ai_models {
    uuid id PK
    uuid provider_id FK
    uuid organization_id "denormalized"
    text name "provider id, e.g. qwen3.5:4b"
    text alias "name clients use"
    text_array capabilities
    int context_window
    enum status "AVAILABLE | NOT_INSTALLED | UNAVAILABLE"
    uuid fallback_model_id FK
    jsonb settings
  }
  conversations {
    uuid id PK
    uuid organization_id FK
    uuid user_id FK
    text title "trigram index"
    bool is_pinned
    timestamptz archived_at
    timestamptz last_message_at
  }
  messages {
    uuid id PK
    uuid conversation_id FK
    uuid organization_id
    enum role "SYSTEM | USER | ASSISTANT | TOOL"
    text content "trigram index"
    enum status "QUEUED ... COMPLETED | FAILED | CANCELLED"
    int input_tokens
    int output_tokens
    int ttft_ms
    float tokens_per_second
    smallint feedback
  }
  api_keys {
    uuid id PK
    uuid organization_id FK
    text prefix "display only"
    text key_hash UK
    text_array scopes
    timestamptz expires_at
    timestamptz revoked_at
  }
  usage_records {
    uuid id PK
    uuid organization_id FK
    text idempotency_key "unique per org"
    enum kind "CHAT | EMBEDDING"
    enum source "DASHBOARD | API"
    enum status "SUCCEEDED | FAILED | CANCELLED"
    int input_tokens
    int output_tokens
    int queue_wait_ms
    decimal estimated_cost_usd
  }
  audit_logs {
    uuid id PK
    uuid organization_id "null = platform event"
    enum actor_type "USER | API_KEY | SYSTEM"
    text action
    jsonb metadata
  }
  system_settings {
    text key PK
    jsonb value
  }
```

Column lists above are abridged; the Prisma schema is authoritative.

## Notable design choices

- **Platform vs tenant rows in one table.** `ai_providers.organization_id` and `ai_models.organization_id`
  are nullable: `NULL` means platform-wide (managed by super admins, visible to every org). Queries use
  `visibleTo(orgId)` = `organization_id = $org OR organization_id IS NULL`.
- **Usage is a ledger, not counters.** Append-only rows with an idempotency key make retries safe and
  allow any aggregation later (billing in Phase 4 reads the same table). Snapshot columns
  (`provider_name`, `model_name`) keep history readable after a model is deleted.
- **Messages keep generation metrics** (TTFT, duration, tokens/s, error code) so the UI and usage
  analytics do not need a second source.
- **Search** uses `pg_trgm` GIN indexes on `conversations.title` and `messages.content`; it is
  case-insensitive substring search, adequate for per-user history. Semantic search arrives with
  pgvector in Phase 2.
- **Retention** is per organization (`conversation_retention_days`), enforced hourly by the worker
  using `last_message_at`; purges are audit-logged.

## Planned tables (later phases)

These are designed but not created yet, so Phase 1 migrations stay minimal:

| Phase | Tables |
| --- | --- |
| 2: Agents & RAG | `agents`, `agent_versions`, `knowledge_bases`, `documents`, `document_chunks` (`embedding vector(1024)`, HNSW index, `organization_id` on every chunk for vector-level tenant filtering), `ingestion_jobs` |
| 3: Tools & integrations | `tools`, `tool_credentials` (encrypted), `tool_calls`, `webhooks`, `webhook_deliveries`, `widgets`, `widget_domains` |
| 4: Workflows & billing | `workflows`, `workflow_runs`, `workflow_steps`, `plans`, `subscriptions`, `quotas`, `invoices` |
| Translation | `translation_jobs`, `translation_segments`, `glossaries`, `glossary_terms`, `translation_memory` (see [TRANSLATION.md](TRANSLATION.md)) |

Vector search must always filter by `organization_id` (and knowledge base) **inside** the SQL query,
not after retrieval, so one tenant's chunks can never be ranked into another tenant's results.

## Operations

```bash
pnpm db:migrate          # create/apply a migration in development
pnpm db:deploy           # apply pending migrations (what the `migrate` container runs)
pnpm db:seed             # development seed data ([DEV] organization and users; refuses in production)
pnpm --filter @xy/database studio
```

Backups: see [DEPLOYMENT.md](DEPLOYMENT.md#backups).
