# Roadmap

Each phase ships working modules end to end (database, API, validation, authorization, UI states,
tests, docs). Dates are not committed; order and scope are.

## Phase 1: Foundation (implemented)

Architecture and monorepo, Docker (dev/cpu/gpu), authentication, organizations and members, RBAC,
Ollama integration and model management, provider abstraction (Ollama, OpenAI, OpenAI-compatible,
Anthropic, Gemini), streaming chat with history, API keys and an OpenAI-compatible API, usage tracking,
server monitoring, audit log, benchmark utility. Status: [PROGRESS.md](PROGRESS.md).

## Recommended next: XY Translate track

A dedicated machine-translation engine (CTranslate2 with M2M100/OPUS-MT) that shares the platform's
CPU scheduler, plus LLM-assisted post-editing, proofreading and QA. Phase 1 already provides the
shared `host` inference pool, the usage `kind` dimension and the job infrastructure it needs.
Design and licensing: [TRANSLATION.md](TRANSLATION.md).

## Phase 2: Agents and knowledge (RAG)

- Agents: versioned system prompt, model, temperature, knowledge bases; publish and roll back.
- Knowledge bases: upload (PDF, DOCX, Markdown, HTML, TXT), parsing, chunking, embeddings with
  `qwen3-embedding:0.6b` (1024-dim) into pgvector with HNSW indexes, filtered by organization inside
  the SQL query.
- Background ingestion jobs (worker, `BACKGROUND` priority so chat stays responsive), re-indexing.
- Retrieval in chat with citations; "searching knowledge" status already exists in the stream
  protocol.
- Evaluation set per agent (questions plus expected sources) before claiming answer quality.

## Phase 3: Tools, integrations and developer platform

- Tool calling: HTTP tools with encrypted credentials, an allowlist and SSRF guard, timeouts, and a
  per-call audit trail. **Validate Qwen3.5 tool calling on the deployed Ollama version first**
  (open upstream issues); keep a structured-output fallback.
- Integrations as tools (ERP and others through their public APIs, nothing coupled into this
  codebase).
- Developer portal: API key management (exists), interactive docs (exists at `/docs`), usage per
  key, webhooks with signed deliveries and retries.
- Embeddable chat widget: per-agent, allowed domains, public key scoped to a widget, rate limits.

## Phase 4: Workflows and billing

- Workflows: trigger → steps (LLM, tool, condition, human approval) with run history and retries.
- Billing: plans, quotas and metering on the existing usage ledger; per-organization limits enforced
  in the gateway; invoices through a payment provider.
- Per-tenant fairness in the scheduler (weighted queues) once quotas exist.
- SSO (OIDC/SAML) and custom roles for enterprise customers.

## Cross-cutting (any phase, when needed)

- Horizontal scale: the API and worker are stateless (all coordination is in Redis/Postgres), so they
  can run as multiple replicas; inference capacity scales by adding providers (GPU hosts, vLLM) as new
  scheduler pools.
- Observability: OpenTelemetry traces and Prometheus metrics export.
- Key rotation tooling (re-encrypt provider secrets with the newest keyring key).
