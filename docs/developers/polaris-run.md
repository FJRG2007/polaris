# Running agents from scripts and CI

`plr run` starts a coding agent session on your Polaris, sends it a prompt and
follows it until the turn ends. The agent's answer goes to stdout and what it
does along the way to stderr, so `plr run "..." > answer.md` keeps only the
answer.

```sh
export POLARIS_URL=https://polaris.example.com
export POLARIS_TOKEN=plk_...   # an API key with agents.manage
plr run "Fix the failing test in src/cart" --repo acme/shop
```

| Option | What it does |
| --- | --- |
| `--repo OWNER/NAME` | The repository the session works in. Without it, a workspace with nothing checked out. |
| `--agent ID` | Which coding agent runs it (`claude` unless you say otherwise). |
| `--model PROVIDER/MODEL` | One of the models you can start that agent on in Polar Code. Without it, the agent's own default. |
| `--title TEXT` | The session's title. The prompt's first line otherwise. |
| `--continue ID`, `--resume ID`, `-r ID` | Send the prompt to that session instead of starting one. |
| `--finish branch\|pull\|merge` | Leave it to finish on its own: it never stops to ask, and ends by pushing its branch, opening a pull request, or merging that once its checks pass. The command returns as soon as the session exists. Needs `--repo`. |
| `--output-format text\|json\|stream-json` | What `claude -p` prints for the same flag: the answer (the default), one result object, or one message per line with the result last. |
| `--format json` | Print every frame of the session's event stream as a line of JSON. |
| `--stop` | End the session when the run is over. |

Exit codes: `0` when the turn ends, `1` when it fails or the session ends
without finishing it, `3` when the agent stops to ask something. Answer it
with `plr run --continue <id> "<answer>"`.

### Claude Code's output formats

`--output-format json` and `stream-json` use the message shapes of Claude
Code's [headless mode](https://code.claude.com/docs/en/headless), so a script
written for `claude -p` reads a Polaris run the same way:

```sh
id=$(plr run "Start a review" --repo acme/shop --output-format json | jq -r '.session_id')
plr run "Now the database queries" --resume "$id" --output-format json | jq -r '.result'
plr run "Fix it" --output-format stream-json | jq -c 'select(.type == "assistant")'
```

The stream opens with a `system`/`init` message (`session_id`, `agent`,
`repo`, `branch`, `model`), then `assistant` messages holding `text` and
`tool_use` blocks and `user` messages holding `tool_result` blocks, and ends
with a `result`: `subtype` (`success` or `error_during_execution`),
`is_error`, `result` (the agent's last answer), `session_id`, `duration_ms`,
`num_turns`, `errors` on a failure, and `waiting: true` when the agent stopped
to ask something. What Polaris does not have is left out rather than made up:
a session keeps a summary of a tool call's input, so `tool_use.input` is
`{ "summary": "..." }`, and there is no `total_cost_usd`. The result is
printed on a failure too, with the exit code above.

The key comes from Account > API keys and needs the `agents.manage`
permission. The key `plr login` stores is limited to deploying, so set
`POLARIS_TOKEN` for `plr run`.

## In GitHub Actions

The `polaris-run` action downloads the CLI from your own Polaris and runs it.
Keep the key in a repository secret.

```yaml
name: Ask Polaris
on:
  workflow_dispatch:
    inputs:
      prompt:
        description: What the agent should do
        required: true
  issue_comment:
    types: [created]

permissions:
  contents: read

jobs:
  run:
    # Only a comment that asks for it, from somebody with write access.
    if: >-
      github.event_name == 'workflow_dispatch' ||
      (startsWith(github.event.comment.body, '/polaris ') &&
       contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.comment.author_association))
    runs-on: ubuntu-latest
    steps:
      - uses: FJRG2007/polaris/.github/actions/polaris-run@main
        with:
          url: ${{ vars.POLARIS_URL }}
          token: ${{ secrets.POLARIS_TOKEN }}
          repo: ${{ github.repository }}
          prompt: ${{ github.event.inputs.prompt || github.event.comment.body }}
```

The workflow never checks out code: the agent works on its own clone inside
Polaris, so nothing from a pull request runs on the runner with your secret.
Do not adapt this to `pull_request_target` with a checkout of the pull
request's code.

## From your own code

`@polaris/sdk` is the typed client the CLI is built on:

```ts
import { createPolarisClient } from "@polaris/sdk";

const polaris = createPolarisClient({ baseUrl: process.env.POLARIS_URL!, token: process.env.POLARIS_TOKEN! });
const { session } = await polaris.sessions.create({ prompt: "Update the changelog", repo: "acme/shop" });
for await (const frame of polaris.sessions.events(session.id)) {
    if (frame.type === "message" && frame.data.role === "agent") console.log(frame.data.body);
    if (frame.type === "event" && frame.data.kind === "turn.end") break;
}
```

A session that runs in a container is also a machine you can use directly:

```ts
const tests = await polaris.sessions.exec.finish(session.id, { command: "npm test", timeoutSeconds: 1800 });
console.log(tests.exitCode, tests.stdout);

await polaris.sessions.files.write(session.id, "data/input.csv", csv);
const { entries } = await polaris.sessions.files.list(session.id, "data");
const report = await (await polaris.sessions.files.read(session.id, "report.pdf")).arrayBuffer();
```

`exec.run()` answers after `waitSeconds` even if the command is still going;
follow it with `exec.read()` and end it, with everything it started, with
`exec.end()`. Paths are full ones or start at the checkout. A session on your
own server or computer has no machine here: those calls answer 409.

`query()` does what `plr run --output-format stream-json` does, in the call
shape of the Claude Agent SDK's
[`query()`](https://code.claude.com/docs/en/agent-sdk/typescript):

```ts
import { query } from "@polaris/sdk";

for await (const message of query({
    prompt: "Update the changelog",
    options: { baseUrl: process.env.POLARIS_URL!, token: process.env.POLARIS_TOKEN!, repo: "acme/shop" }
})) {
    if (message.type === "result") console.log(message.result, message.session_id);
}
```

`options.resume` prompts an earlier session, `options.signal` stops the turn
on Polaris when it is aborted, and `options.stopWhenDone` ends the session.

`events()` reconnects by itself and picks up after the last frame it received,
so a dropped connection neither repeats nor skips anything. The routes are in
the API reference under Polar: `/api/v1/sessions` and the routes below it.
