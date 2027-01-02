/**
 * The ready-made setups Polar settings > API shows for each client: where it
 * is pointed and how it is given the key. The code is code (never
 * translated); what each one is for is in the catalog, under
 * `gatewayApi.snippets.<id>`.
 *
 * Every snippet reads the key from `POLAR_API_KEY` rather than holding it,
 * so a copied snippet never carries a secret into a chat or a file.
 *
 * Each follows the client's own documentation: Claude Code's
 * ANTHROPIC_BASE_URL/ANTHROPIC_AUTH_TOKEN, Codex's `model_providers` table in
 * ~/.codex/config.toml, Continue's `config.yaml` (`provider: openai`,
 * `apiBase`), Gemini CLI's GOOGLE_GEMINI_BASE_URL/GEMINI_API_KEY, the OpenAI
 * and Anthropic SDKs' `base_url` (`baseURL` in Node.js), and Ollama's
 * OLLAMA_HOST.
 *
 * Pure.
 */

export const SNIPPET_IDS = [
    "node",
    "curl",
    "openai",
    "anthropic",
    "claudeCode",
    "codex",
    "continue",
    "geminiCli",
    "ollama"
] as const;
export type SnippetId = (typeof SNIPPET_IDS)[number];

export interface GatewayBases {
    /** OpenAI-compatible clients: the root plus /polar/v1. */
    openai: string;
    /** Anthropic and Gemini clients add their own /v1 or /v1beta: the root plus /polar. */
    anthropic: string;
    gemini: string;
    /** Ollama clients add /api/...: the root plus /polar/ollama. */
    ollama: string;
}

/** The base URLs on the API's root: its own hostname, or `/api` on the
 *  dashboard's (`apiRoot` in lib/api-addresses). Pure. */
export function gatewayBases(root: string): GatewayBases {
    const base = `${root.replace(/\/+$/, "")}/polar`;
    return {
        openai: `${base}/v1`,
        anthropic: base,
        gemini: base,
        ollama: `${base}/ollama`
    };
}

export interface Snippet {
    id: SnippetId;
    language: "bash" | "javascript" | "python" | "toml" | "yaml";
    code: string;
}

/** Every client's setup, on these bases, with `model` as the model id. Pure. */
export function gatewaySnippets(bases: GatewayBases, model: string): Snippet[] {
    const quoted = JSON.stringify(model);
    return [
        {
            id: "node",
            language: "javascript",
            code: `import OpenAI from "openai";

const client = new OpenAI({ baseURL: "${bases.openai}", apiKey: process.env.POLAR_API_KEY });
const answer = await client.chat.completions.create({
    model: ${quoted},
    messages: [{ role: "user", content: "Hello" }]
});
console.log(answer.choices[0].message.content);`
        },
        {
            id: "curl",
            language: "bash",
            code: `curl ${bases.openai}/chat/completions \\
  -H "Authorization: Bearer $POLAR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": ${quoted}, "messages": [{"role": "user", "content": "Hello"}]}'`
        },
        {
            id: "openai",
            language: "python",
            code: `import os
from openai import OpenAI

client = OpenAI(base_url="${bases.openai}", api_key=os.environ["POLAR_API_KEY"])
answer = client.chat.completions.create(
    model=${quoted},
    messages=[{"role": "user", "content": "Hello"}],
)
print(answer.choices[0].message.content)`
        },
        {
            id: "anthropic",
            language: "python",
            code: `import os
from anthropic import Anthropic

client = Anthropic(base_url="${bases.anthropic}", api_key=os.environ["POLAR_API_KEY"])
answer = client.messages.create(
    model=${quoted},
    max_tokens=1024,
    messages=[{"role": "user", "content": "Hello"}],
)
print(answer.content[0].text)`
        },
        {
            id: "claudeCode",
            language: "bash",
            code: `export ANTHROPIC_BASE_URL="${bases.anthropic}"
export ANTHROPIC_AUTH_TOKEN="$POLAR_API_KEY"
claude`
        },
        {
            id: "codex",
            language: "toml",
            code: `# ~/.codex/config.toml
model = ${quoted}
model_provider = "polaris"

[model_providers.polaris]
name = "Polaris"
base_url = "${bases.openai}"
env_key = "POLAR_API_KEY"
wire_api = "responses"`
        },
        {
            id: "continue",
            language: "yaml",
            code: `# ~/.continue/config.yaml (Cursor: Settings > Models > Override OpenAI Base URL)
models:
  - name: Polaris
    provider: openai
    model: ${quoted}
    apiBase: ${bases.openai}
    apiKey: \${{ secrets.POLAR_API_KEY }}
    roles: [chat, edit, apply, autocomplete]`
        },
        {
            id: "geminiCli",
            language: "bash",
            code: `export GOOGLE_GEMINI_BASE_URL="${bases.gemini}"
export GEMINI_API_KEY="$POLAR_API_KEY"
gemini -m ${quoted.replaceAll("/", "~")}`
        },
        {
            id: "ollama",
            language: "bash",
            code: `export OLLAMA_HOST="${bases.ollama}"
export OLLAMA_API_KEY="$POLAR_API_KEY"
curl $OLLAMA_HOST/api/chat -H "Authorization: Bearer $OLLAMA_API_KEY" \\
  -d '{"model": ${quoted}, "messages": [{"role": "user", "content": "Hello"}]}'`
        }
    ];
}
