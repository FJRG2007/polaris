# API addresses

[Leer en español](api-addresses.es.md) - [Back to the developer guide](README.md)

Every app's API is at `/<app>/v1/...`:

| Your Polaris | Base address |
| --- | --- |
| Has a hostname for the API (Domains) | `https://api.example.com/<app>/v1` |
| Does not | `https://polaris.example.com/api/<app>/v1` |

| App | What is under it |
| --- | --- |
| `polar` | `chat/completions`, `completions`, `messages`, `responses`, `models`, `embeddings`, `images`, `audio`, `usage`, `t/<token>/...` |
| `code` | `sessions`, `environments` |
| `deploy` | `projects`, `services`, `deployments`, `domains`, `environments`, `variables`, `ci-token`, `store`, `tunnels` |
| `mail-server` | `email` |
| `vpn` | `connect` |
| `analytics` | `stats`, `events`, `identify` |
| `automations` | `alerts/<id>/...` |
| `account` | `me`, `cli/session` |

Every call takes `Authorization: Bearer plk_...`, a key from Account > API keys.
A session cookie never counts. All routes: `/api/openapi.json`, or the API
reference in Account > API keys.

## Clients of Polar

| Client | Base address |
| --- | --- |
| OpenAI SDKs and compatible tools | `.../polar/v1` |
| Anthropic SDKs, Claude Code (adds `/v1/messages`) | `.../polar` |
| Gemini SDKs, Gemini CLI (adds `/v1beta`) | `.../polar` |
| Ollama clients (add `/api/...`) | `.../polar/ollama` |

## Older addresses

The addresses published before (`/api/v1/...`, `/api/v1beta/...`,
`/api/ollama/...`, `/api/alerts/...`, `/api/cli/session`) keep answering the same
way, so nothing you built has to change. `/api/mcp` and `/api/openapi.json`
belong to no app and stay where they are.
