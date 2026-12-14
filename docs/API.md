# XY AI — HTTP API (Phase 1)

Interactive OpenAPI documentation is served by the API at **`/docs`** (JSON at `/docs/json`).
This page explains the conventions and lists every Phase 1 route. Request and response
schemas live in [`packages/shared/src/schemas`](../packages/shared/src/schemas), which the
API uses for validation and OpenAPI generation, and the web app imports for its types.

## Conventions

| Topic | Rule |
|---|---|
| Base path | Everything is under `/v1` except `/health*` and `/docs*`. |
| Naming | camelCase JSON, except the OpenAI-compatible endpoints, which use OpenAI's snake_case shapes so existing SDKs work unchanged. |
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
