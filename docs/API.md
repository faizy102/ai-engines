# XY AI — HTTP API (Phase 1)

Interactive OpenAPI documentation is served by the API at **`/docs`** (JSON at `/docs/json`).
This page explains the conventions and lists every Phase 1 route. Request and response
schemas live in [`packages/shared/src/schemas`](../packages/shared/src/schemas), which the
API uses for validation and OpenAPI generation, and the web app imports for its types.

## Conventions

| Topic | Rule |
|---|---|
| Base path | Everything is under `/v1` except `/health*` and `/docs*`. |
| Naming | camelCase JSON, except the OpenAI-compatible endpoints, which use OpenAI's snake_case shapes so existing SDKs work unchanged, and the XY Translate integration endpoints (`/v1/translate*`, `/v1/ai/*`, `/v1/jobs*`, `/v1/languages`, `/v1/detect`), which use snake_case for external systems. |
| IDs | UUIDv7 strings. |
| Timestamps | ISO-8601 strings (UTC). |
| Pagination | `?cursor=&limit=` → `{ "data": [...], "nextCursor": string \| null }`. |
| Collections | Non-paginated lists are wrapped: `{ "data": [...] }`. |
| Errors | `{ "error": { "code", "message", "details"?, "requestId"? } }`, with codes and statuses in [`errors.ts`](../packages/shared/src/errors.ts). |
| Request id | Every response carries `X-Request-Id`. |

### Authentication

There are two credential types:

1. **User session (dashboard).** `POST /v1/auth/login` returns a short-lived JWT `accessToken`
   (15 min) and sets an httpOnly refresh cookie `xy_rt` (path `/v1/auth`, SameSite=Strict).
   Send `Authorization: Bearer <accessToken>`. When it expires, call `POST /v1/auth/refresh`
   (cookie + header `X-Requested-With: xy-web`) to get a new one. Refresh tokens rotate on every
   use, and reusing an old refresh token revokes the whole session family.
2. **API key (external apps).** Send `Authorization: Bearer xyai_sk_...`. A key belongs to one
   organization and carries scopes (`chat`, `embeddings`, `models:read`). It works only on routes
   marked **API key** below.

### Organization context

Org-scoped routes need the active organization. With a user session, send
`X-Organization-Id: <uuid>`. The API checks membership and role on every request, so the
header is only a selector, not a grant. API keys are bound to their organization, so the header
is ignored.

Permissions come from [`packages/permissions`](../packages/permissions/src/index.ts). They are
shown in brackets below.

## Routes

### Health
| Method | Path | Notes |
|---|---|---|
| GET | `/health` | Liveness. |
| GET | `/health/ready` | Checks Postgres and Redis. |

### Auth
| Method | Path | Body → Response |
|---|---|---|
| POST | `/v1/auth/register` | `registerBody` → `sessionResponse`. Creates an org unless `invitationToken` is given. Disabled when `ALLOW_SIGNUP=false` (invitations still work). |
| POST | `/v1/auth/login` | `loginBody` → `sessionResponse` |
| POST | `/v1/auth/refresh` | cookie + `X-Requested-With: xy-web` → `sessionResponse` |
| POST | `/v1/auth/logout` | cookie + `X-Requested-With: xy-web` → `{ ok }` |
| GET | `/v1/auth/me` | → `meResponse` |
| POST | `/v1/auth/change-password` | `changePasswordBody` → `{ ok }` (revokes all other sessions) |

### Organizations, members, invitations
| Method | Path | Body → Response | Permission |
|---|---|---|---|
| GET | `/v1/organizations` | → `{ data: MembershipDto[] }` | session |
| POST | `/v1/organizations` | `createOrganizationBody` → `OrganizationDto` | session (caller becomes OWNER) |
| POST | `/v1/organizations/switch` | `switchOrganizationBody` → `{ ok }` | member of target |
| GET | `/v1/organizations/current` | → `OrganizationDto` | org:read |
| PATCH | `/v1/organizations/current` | `updateOrganizationBody` → `OrganizationDto` | org:update |
| GET | `/v1/members` | → `{ data: MemberDto[] }` | members:read |
| PATCH | `/v1/members/:id` | `updateMemberBody` → `MemberDto` | members:manage |
| DELETE | `/v1/members/:id` | → `{ ok }` | members:manage, or self (leave) |
| GET | `/v1/invitations` | → `{ data: InvitationDto[] }` | members:manage |
| POST | `/v1/invitations` | `createInvitationBody` → `createInvitationResponse` | members:manage |
| DELETE | `/v1/invitations/:id` | → `{ ok }` | members:manage |
| GET | `/v1/invitations/lookup?token=` | → `invitationLookupResponse` | public |
| POST | `/v1/invitations/accept` | `acceptInvitationBody` → `meResponse` | session (email must match) |
| GET | `/v1/audit-logs?cursor&limit` | → paginated `AuditLogDto` | audit:read |

### AI providers and models
| Method | Path | Body → Response | Permission |
|---|---|---|---|
| GET | `/v1/ai-providers` | → `{ data: ProviderDto[] }` (org + platform; secrets never returned) | providers:read |
| POST | `/v1/ai-providers` | `createProviderBody` → `ProviderDto` | providers:manage; `scope: PLATFORM` requires super admin |
| PATCH | `/v1/ai-providers/:id` | `updateProviderBody` → `ProviderDto` | same as create |
| DELETE | `/v1/ai-providers/:id` | → `{ ok }` | same as create |
| POST | `/v1/ai-providers/:id/test` | → `testProviderResponse` | same as create |
| POST | `/v1/ai-providers/:id/sync-models` | → `syncModelsResponse` | same as create |
| GET | `/v1/ai-providers/:id/ollama` | → `ollamaStatusDto` | super admin |
| POST | `/v1/ai-providers/:id/ollama/pull` | `ollamaPullBody` → `ollamaPullJobDto` (202) | super admin; allowlisted names only |
| GET | `/v1/ai-providers/:id/ollama/pulls` | → `{ data: OllamaPullJobDto[] }` | super admin |
| POST | `/v1/ai-providers/:id/ollama/load` | `ollamaModelBody` → `{ ok }` | super admin |
| POST | `/v1/ai-providers/:id/ollama/unload` | `ollamaModelBody` → `{ ok }` | super admin |
| DELETE | `/v1/ai-providers/:id/ollama/models` | `ollamaModelBody` → `{ ok }` | super admin |
| GET | `/v1/ai-models?capability=&all=` | → `{ data: AiModelDto[] }` | models:read (`all=true` needs models:manage) |
| PATCH | `/v1/ai-models/:id` | `updateAiModelBody` → `AiModelDto` | models:manage (platform models: super admin) |

### Conversations and chat
Users see only their own conversations.

| Method | Path | Body → Response | Permission |
|---|---|---|---|
| GET | `/v1/conversations?search&archived&cursor&limit` | → paginated `ConversationDto` (pinned first, then most recent) | chat:use |
| POST | `/v1/conversations` | `createConversationBody` → `ConversationDto` | chat:use |
| GET | `/v1/conversations/:id` | → `ConversationDetailDto` | chat:use |
| PATCH | `/v1/conversations/:id` | `updateConversationBody` → `ConversationDto` | chat:use |
| DELETE | `/v1/conversations/:id` | → `{ ok }` | chat:use |
| POST | `/v1/conversations/:id/messages` | `sendMessageBody` → **SSE** | chat:use |
| POST | `/v1/conversations/:id/regenerate` | `regenerateBody` → **SSE** (replaces the last assistant reply) | chat:use |
| POST | `/v1/conversations/:id/messages/:messageId/edit` | `editMessageBody` → **SSE** (rewrites a user message, drops everything after it) | chat:use |
| POST | `/v1/conversations/:id/messages/:messageId/cancel` | → `{ ok }` | chat:use |
| POST | `/v1/conversations/:id/messages/:messageId/feedback` | `feedbackBody` → `MessageDto` | chat:use |

#### Streaming protocol

The three SSE endpoints respond with `Content-Type: text/event-stream`. Validation and
authorization errors arrive as normal JSON errors **before** the stream opens. Frames look like
`event: <name>\ndata: <json>\n\n`, typed as `ChatStreamEvent` in
[`conversations.ts`](../packages/shared/src/schemas/conversations.ts):

| Event | Payload | When |
|---|---|---|
| `meta` | conversationId, persisted `userMessage`, `assistantMessageId`, `removedMessageIds`, `model` | first |
| `status` | `status` (QUEUED, PREPARING_CONTEXT, GENERATING…), `queuePosition?` | on every transition; QUEUED repeats while the position changes |
| `model` | `model`, `reason` | a fallback model took over |
| `reasoning` | `content` chunk | thinking models with reasoning enabled |
| `delta` | `content` chunk | answer tokens, as the provider emits them (real streaming) |
| `done` | final persisted `MessageDto` (tokens, TTFT, tokens/s) | success, or cancellation with partial content |
| `error` | `code`, `message` | failure; the assistant message is persisted as FAILED |

Comment frames (`: ping`) are sent every 15 s to keep proxies from closing idle streams.
Closing the connection cancels the generation upstream. The explicit `cancel` route also works
across API instances (via Redis pub/sub).

### API keys
| Method | Path | Body → Response | Permission |
|---|---|---|---|
| GET | `/v1/api-keys` | → `{ data: ApiKeyDto[] }` | api_keys:read |
| POST | `/v1/api-keys` | `createApiKeyBody` → `createApiKeyResponse` (secret shown once) | api_keys:manage |
| POST | `/v1/api-keys/:id/rotate` | → `createApiKeyResponse` (old key revoked) | api_keys:manage |
| DELETE | `/v1/api-keys/:id` | → `{ ok }` (revoke) | api_keys:manage |

### Usage and monitoring
| Method | Path | Body → Response | Permission |
|---|---|---|---|
| GET | `/v1/usage?from&to&interval` | → `usageResponse` (summary, time series, per model) | usage:read |
| GET | `/v1/usage/records?status&cursor&limit` | → paginated `UsageRecordDto` | usage:read |
| GET | `/v1/system/status` | → `systemStatusDto` (queue and provider health) | any member |
| GET | `/v1/admin/monitoring` | → `monitoringOverviewDto` (CPU, RAM, disk, Ollama, queues, workers, alerts) | super admin |

### OpenAI-compatible
These accept a user session (+ `X-Organization-Id`) **or an API key**.

| Method | Path | Notes | Scope |
|---|---|---|---|
| GET | `/v1/models` | OpenAI list format with extra `xy_*` fields | models:read |
| POST | `/v1/chat/completions` | `stream: true` gives OpenAI-style SSE `data:` chunks ending with `data: [DONE]`. Honors `Idempotency-Key` for usage accounting. | chat |
| POST | `/v1/embeddings` | OpenAI embeddings format | embeddings |

`model` accepts a model **alias** as listed by `/v1/models`, e.g. `qwen3.5:4b`.
Organization models shadow platform models with the same alias.

```bash
curl https://ai.example.com/v1/chat/completions \
  -H "Authorization: Bearer $XYAI_API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"qwen3.5:4b","messages":[{"role":"user","content":"Hello"}],"stream":true}'
```

## XY Translate

Design and behaviour: [TRANSLATION.md](TRANSLATION.md). Integration endpoints accept a user
session (+ `X-Organization-Id`) **or an API key**. API key scopes: `translate` (MT, QA, jobs,
languages) and `ai_translate` (LLM translation and AI tasks). They use snake_case, and their
paged lists return `next_cursor`.

Every segment result carries its segment `id`, `status` (`ok` | `failed`), `translation` (null
when failed), `engine`, `model`, `model_version`, `cached`, `validation` (`valid`, `strategy`,
`protected_spans`, `issues[]`) and `error`. A segment whose markup could not be preserved is
returned as `failed`, never with damaged tags.

Segment error codes: `TAG_VALIDATION_FAILED` (markup could not be kept intact),
`SEGMENT_TOO_LONG` (a sentence is longer than the MT model accepts; the cut-off translation is not
returned), `VALIDATION_FAILED` (another blocking check), plus engine errors such as
`TRANSLATION_SERVICE_UNAVAILABLE` or `MODEL_UNAVAILABLE` when no engine could serve the segment.

Inline `glossary` entries are `{ source, target, do_not_translate?, case_sensitive?, target_lang? }`.
An entry with `target_lang` is used only for that target, so a multi-target batch can carry each
language's terms.

### Translation
| Method | Path | Body → Response | Permission / scope |
|---|---|---|---|
| POST | `/v1/translate` | `translateRequest` → `translateResponse`. Synchronous, ≤ 100 segments / 20,000 characters. `engine` defaults to `mt`. | translation:use / `translate` (`engine: "llm"` also needs ai_translation:use) |
| POST | `/v1/translate/batch` | `batchTranslateRequest` → `202 TranslationJobDto`. Multi-target, ≤ 10,000 segments. Honors `Idempotency-Key`. | translation:use / `translate` |
| POST | `/v1/ai/translate` | `aiTranslateRequest` → `translateResponse`. LLM with context, neighbours, glossary, TM, style guide. | ai_translation:use / `ai_translate` |
| POST | `/v1/ai/post-edit` | `postEditRequest` → `postEditResponse` | ai_translation:use / `ai_translate` |
| POST | `/v1/ai/proofread` | `proofreadRequest` → `proofreadResponse` | ai_translation:use / `ai_translate` |
| POST | `/v1/ai/qa` | `qaRequest` → `qaResponse`. Deterministic checks; `llm_review: true` adds an MQM-style LLM review. | translation:use (+ ai_translation:use for `llm_review`) |
| POST | `/v1/ai/terminology` | `terminologyRequest` → `terminologyResponse` | ai_translation:use / `ai_translate` |
| POST | `/v1/detect` | `{ texts[] }` → `{ results: [{ language, name, confidence }] }` | translation:use / `translate` |
| GET | `/v1/languages?source&target&engine` | → languages, engines (MT models and LLMs, with availability) and, for a pair, the engines in routing order | translation:use / `translate` |

### Jobs
| Method | Path | Body → Response | Permission / scope |
|---|---|---|---|
| GET | `/v1/jobs?status&cursor&limit` | → `{ data: TranslationJobDto[], next_cursor }` (API keys see their own jobs) | translation:use / `translate` |
| GET | `/v1/jobs/:id` | → `TranslationJobDto` with progress | translation:use / `translate` |
| GET | `/v1/jobs/:id/results?target_lang&status&cursor&limit&include_source` | → `jobResultsResponse`, ordered by segment position | translation:use / `translate` |
| GET | `/v1/jobs/:id/events` | SSE: `progress` events, then `done` | translation:use / `translate` |
| POST | `/v1/jobs/:id/cancel` | → `TranslationJobDto` (finished units are kept) | translation:use / `translate` |
| POST | `/v1/jobs/:id/retry` | → `TranslationJobDto` (failed and cancelled units re-queued) | translation:use / `translate` |

Job callbacks are signed: `XY-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`
([details](TRANSLATION.md#callbacks)).

```bash
curl https://api.ai.example.com/v1/translate \
  -H "Authorization: Bearer $XYAI_API_KEY" -H "Content-Type: application/json" \
  -d '{"source_lang":"en","target_lang":"de","segments":[{"id":"s1","text":"Click <b>Save</b>, {name}."}]}'
```

### Translation management (dashboard, camelCase)
| Method | Path | Notes | Permission |
|---|---|---|---|
| GET | `/v1/translation/models` | MT models with license, status, loaded state | translation:use |
| GET | `/v1/translation/catalog` | Installable models from the MT service | super admin |
| POST | `/v1/translation/models/install` | `{ repo, revision?, force? }` → `202 { jobId, modelId }` (worker job) | super admin |
| PATCH | `/v1/translation/models/:id` | `{ isEnabled?, acknowledgeLicense? }`. Enabling needs an acknowledged license (`409 LICENSE_REVIEW_REQUIRED`). | super admin |
| DELETE | `/v1/translation/models/:id` | Removes the model from the service | super admin |
| POST | `/v1/translation/models/:id/load`, `/unload` | Memory management | super admin |
| POST | `/v1/translation/models/sync` | Re-read the service's models and TranslateGemma models in Ollama | super admin |
| GET | `/v1/translation/service` | Service status, CPU/RSS, install progress | super admin |
| GET / PUT | `/v1/translation/llm-languages` | Languages offered for LLM translation | read: translation:use; write: super admin |
| GET / POST | `/v1/translation/routes` | Language-pair routes (`scope`: `PLATFORM` or `ORGANIZATION`) | read: translation:use; write: translation:manage (platform: super admin) |
| PATCH / DELETE | `/v1/translation/routes/:id` | | as above |
| GET / PUT | `/v1/translation/settings` | Organization defaults: engine, LLM, formality, style guide, cache, retention, webhook URL and secret | read: translation:use; write: translation:manage |
| GET | `/v1/translation/stats?from&to&interval` | Volume, throughput, failures, per-model comparison, job counts | translation:use |
| GET / POST | `/v1/translation/glossaries` | Glossaries (one language pair each) | read: translation:use (API keys allowed); write: translation:manage |
| GET / PATCH / DELETE | `/v1/translation/glossaries/:id` | | as above |
| GET / POST | `/v1/translation/glossaries/:id/terms` | Paged, `?q=` search | as above |
| PATCH / DELETE | `/v1/translation/glossaries/:id/terms/:termId` | | translation:manage |
| POST | `/v1/translation/glossaries/:id/import` | `{ format: csv\|tsv\|json\|tmx, content, replace }` → `importResult` | translation:manage |
| GET | `/v1/translation/glossaries/:id/export` | CSV | translation:use |
| GET / POST | `/v1/translation/memory` | TM entries (`?sourceLang&targetLang&q&cursor`) | read: translation:use; write: translation:manage |
| PATCH / DELETE | `/v1/translation/memory/:id` | | translation:manage |
| POST | `/v1/translation/memory/search` | Fuzzy matches with scores | translation:use (API keys allowed) |
| POST | `/v1/translation/memory/import` | TMX/CSV/TSV/JSON | translation:manage |
| GET | `/v1/translation/memory/export?sourceLang&targetLang` | TMX | translation:use |
