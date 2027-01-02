# Direcciones de la API

[Read in English](api-addresses.md) - [Volver a la guía de desarrollo](README.md)

La API de cada app está en `/<app>/v1/...`:

| Tu Polaris | Dirección base |
| --- | --- |
| Tiene un dominio para la API (Dominios) | `https://api.example.com/<app>/v1` |
| No lo tiene | `https://polaris.example.com/api/<app>/v1` |

| App | Qué incluye |
| --- | --- |
| `polar` | `chat/completions`, `completions`, `messages`, `responses`, `models`, `embeddings`, `images`, `audio`, `usage`, `t/<token>/...` |
| `code` | `sessions`, `environments` |
| `deploy` | `projects`, `services`, `deployments`, `domains`, `environments`, `variables`, `ci-token`, `store`, `tunnels` |
| `mail-server` | `email` |
| `vpn` | `connect` |
| `analytics` | `stats`, `events`, `identify` |
| `automations` | `alerts/<id>/...` |
| `account` | `me`, `cli/session` |

Cada llamada lleva `Authorization: Bearer plk_...`, una clave de Cuenta > Claves
de API. Una cookie de sesión nunca cuenta. Todas las rutas:
`/api/openapi.json`, o la referencia de la API en Cuenta > Claves de API.

## Clientes de Polar

| Cliente | Dirección base |
| --- | --- |
| SDK de OpenAI y herramientas compatibles | `.../polar/v1` |
| SDK de Anthropic, Claude Code (añade `/v1/messages`) | `.../polar` |
| SDK de Gemini, Gemini CLI (añade `/v1beta`) | `.../polar` |
| Clientes de Ollama (añaden `/api/...`) | `.../polar/ollama` |

## Direcciones anteriores

Las publicadas antes (`/api/v1/...`, `/api/v1beta/...`, `/api/ollama/...`,
`/api/alerts/...`, `/api/cli/session`) siguen respondiendo igual, así que nada
de lo que hiciste tiene que cambiar. `/api/mcp` y `/api/openapi.json` no son de
ninguna app y se quedan donde están.
