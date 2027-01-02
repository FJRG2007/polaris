# Polaris for VS Code

Polar's own extension, in `apps/vscode`. It is built into the dashboard image and
served by the instance, so each Polaris hands out the version that matches it.

## Layout

| Path | Holds |
| --- | --- |
| `src/auth` | Sign-in through the browser, instances and keys (`SecretStorage`) |
| `src/api` | The HTTP client, errors and the chat-completions wire |
| `src/view`, `src/webview` | The sidebar: host state, page and its script |
| `src/chat`, `src/code` | The two tabs |
| `src/context`, `src/changes` | What is attached, and what is proposed or changed |
| `src/features` | Commit message, completions, status bar |
| `scripts` | esbuild bundles and the `.vsix` writer |

## Commands

```sh
npm run typecheck -w @polaris/vscode
npm test -w @polaris/vscode
npm run package -w @polaris/vscode   # dist/polaris.vsix and dist/vsix.json
```

Build `@polaris/sdk` first: the bundle takes its stream reader and schemas.

## Server side

| Route | Does |
| --- | --- |
| `/api/vscode/authorize`, `/claim` | Device sign-in, approved at `/account/vscode` |
| `/api/vscode/session` | Sign out, which revokes the key |
| `/api/vscode/extension`, `/version` | The `.vsix` with this instance's address in it, and its digest |
| `/api/v1/sessions/{id}/permission` | What a session is waiting on, and the answer |

The key is an API key of kind `vscode`, limited to `lib/vscode/scopes.ts`.

## Rules

- Nothing git ignores and no file holding secrets is sent unless the person picks
  it. In an untrusted folder git is not run and nothing is sent unasked.
- The page renders text as text, under a nonce CSP with no remote source.
- A proposed file is applied only while the file is what it was when proposed.
- Raise `version` in `apps/vscode/package.json` when what ships changes; installed
  copies compare it with the served one.
- Every text goes through `vscode.l10n.t`, with its Spanish in
  `l10n/bundle.l10n.es.json`.
