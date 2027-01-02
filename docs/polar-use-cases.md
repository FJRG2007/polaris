# Polar: use cases it must meet

What a person does with Polar, what has to happen, and the test that proves it.
Tests are written from this list, not from the code. A case is **met** only when
its end-to-end test has passed on the real thing: the built dashboard, a real
session machine and the real command-line tools, with scripted providers in
place of paid ones. A unit test alone never makes a case met.

States: **met**, **built** (code exists, no end-to-end pass yet), **part**
(something named in the row is missing), **missing**.

## 1. Give it work and go to sleep

The person hands over a task, closes the laptop and finds it done in the
morning. This is the case everything else is judged by.

### Rules that hold for every row

1. **It never asks.** No question, plan, permission or confirmation waits for
   the person. A question is answered "decide yourself". A permission is allowed
   or refused at once, and a refusal tells the agent to find another way.
2. **It never stops short.** It goes on for days if the work takes days. It ends
   only when the work is done, is judged impossible, makes no progress for many
   turns, or the person stops it.
3. **It survives what happens at night**: a usage limit, a provider that is
   down, an expired window, a restart of Polaris, of the server or of the
   machine, a turn that hangs, a full conversation.
4. **It never loses work.** Whatever the ending, the changes are on a branch.
5. **It never wakes the person** for something it can settle. It tells them when
   the work is done, and when only they can help (a sign-in, an approval the
   repository demands).
6. **It never claims what it did not do.** Unfinished work says so and is never
   merged.
7. **It stays inside what was allowed.** Without Full access, risky actions are
   refused, not performed.

### Cases

| Id | The person | What must happen | Test | State |
| --- | --- | --- | --- | --- |
| N1 | Opens a task in Tasks, gives it to Polar on a Claude subscription, picks "Merge it" | The work is done, pushed, opened as a pull request and merged with their account once its checks pass; the task moves to done | `night.e2e`: "a task given to Polar is merged by morning" | built |
| N2 | The same with "Open a pull request" or "Save to its branch" | It ends there, and the person is told | `night.e2e`: one per ending | built |
| N3 | Writes the task in Polar Code instead, and leaves | The same as N1 | `night.e2e`: started from the composer | built |
| N4 | Selects several tasks and gives them all to agents | Each ends as in N1, with no question | `run-finish.test` | built |
| N5 | Leaves a scheduled task that runs every night | Each run ends with no question | `session-finish.test`, `notices.test` | built |
| N6 | Leaves it in Full access | No permission prompt is ever shown | `night.e2e`: the agent uses every kind of tool | built |
| N7 | Leaves it in Ask, Edits or Auto | Ordinary work goes ahead, risky actions are refused with words, nothing waits | `session-finish.test`, `night.e2e` | built |
| N8 | The agent asks a question or proposes a plan | It is told to decide, or the plan is approved, in under a second | `night.e2e` | built |
| N9 | The subscription reaches its limit at 2:00 and resets at 5:00 | Another account of theirs takes over, or it rests and carries on at 5:00. It is not counted as being stuck | `session-finish.test`, `night.e2e` with a short window | built |
| N10 | The provider answers errors for hours | The turn is tried again after 5, 10, 20, 40 and then every 60 minutes until it works | `finish.test`, `session-finish.test` | built |
| N11 | Polaris updates itself or restarts in the middle | The same conversation goes on | `night.e2e` restarts the dashboard | built |
| N12 | The server reboots, or the session's machine ends | The machine starts again on the same conversation, up to six times in a row | `session-finish.test` | built |
| N13 | A turn hangs with no sign of life | After 90 minutes it is stopped and asked again | `session-finish.test` | built |
| N14 | The work needs 300 turns or three days | It goes on | `finish.test` | built |
| N15 | The agent goes round in circles | After 40 turns that change nothing it stops, opens what it has and says so | `finish.test` | built |
| N16 | The conversation outgrows the model's window | It is compacted and goes on, still knowing the task | `night.e2e` | built |
| N17 | Its pull request fails a check or gets a review comment | It fixes it and pushes again | `night.e2e`: a check that fails once | built |
| N18 | The base branch moved meanwhile | The branch is brought up to date; a conflict goes back to the agent | `session-finish.test` | built |
| N19 | The repository demands an approval | It is not merged, and the person is told that is what is missing | `session-finish.test` | built |
| N20 | Their permission to run agents is taken away at night | Nothing more is sent | `session-finish.test` | built |
| N21 | Opens the phone at breakfast | One line says how it ended, with the pull request, what was done and what it cost | `night.e2e`: read on a phone | built |
| N22 | Presses Stop, or takes the work back | It stops and never starts again by itself | `session-finish.test`, `night.e2e` | built |
| N23 | Does all of this on Codex, OpenCode, Gemini or Polar's own agent | The same | `night.e2e`: each of the four, started with a key | built |
| N25 | Gives the task from a script, a phone shortcut or another assistant (`plr run --finish`, the API, the tools) | The same as N1; a session may only start one that merges when it was itself left to merge | `session-api.test`, `night.e2e` (N23) | built |
| N24 | Leaves five tasks at once | All go on; one that is waiting never blocks another | `night.e2e`: three at once, one of them slow | built |
| N26 | Leaves it on their own computer | It stays awake while the work goes on, all night on mains power; the work is pushed with that computer's git and ends as in N1 | `stay-awake.test`, `save-work.test`, `session-work-computer.test` | built |
| N27 | That computer restarts, sleeps or updates Polaris in the middle | The session starts again by itself once the computer is back, in the same folder and conversation, with its work | `sessions.test`, `computer-ended.test`, `session-finish.test` | built |

## 2. Any provider, any moment

| Id | The person | What must happen | Test | State |
| --- | --- | --- | --- | --- |
| P1 | Connects any provider of the catalog and says "hola" in Chat | It answers, streaming | `providers.e2e` | built |
| P2 | The same in Code | It answers and can use its tools | `engines.e2e`, `sessions-other.e2e` | built |
| P3 | Uses a subscription (Claude, ChatGPT, Copilot, Gemini) instead of a key | The same, with the sign-in renewed by Polaris | `signins.e2e` | part: never run on a real subscription |
| P4 | Changes model or provider in the middle of a conversation, several times, Claude to ChatGPT and back included | The next answer knows everything said before | `switch.e2e` | built |
| P5 | A key is wrong, spent or limited | The screen says which and offers the way out; with others available it moves to the next | `polar-tour.e2e` | built |
| P6 | Leaves it on automatic | A fitting model answers, and the answer says which | `gateway.e2e` | built |
| P7 | Uses a model on their own computer or server | It answers, and says so when that computer is off | `computer.e2e` | built |

## 3. Chat

| Id | The person | What must happen | Test | State |
| --- | --- | --- | --- | --- |
| C1 | Writes and presses Enter | Their message shows at once; the answer starts streaming | `polar-tour.e2e` | built |
| C2 | Reloads or closes the tab during an answer | The answer goes on and is there when they come back | `polar-tour.e2e` | built |
| C3 | Stops, edits a message, asks again | The conversation follows the newest version and keeps the old one | `polar-tour.e2e` | built |
| C4 | Attaches a PDF, an image, a spreadsheet | The model reads it; what it cannot read is said before sending | `polar-tour.e2e` (a spreadsheet) | built |
| C5 | Asks for an image, selects a part and asks for a change | That part is what the provider is told to change, and the picture before it is kept | `media.e2e` | built |
| C6 | Talks by voice, interrupts it | It stops talking within a second and a half and listens | `voice.e2e` | built |
| C7 | Asks about the weather, a comparison, some figures | A small clear drawing, not a wall of text | `polar-tour.e2e` (chart) | built |
| C8 | Has five hundred chats | The list opens at once and search finds an old one | `polar-tour.e2e` | built |
| C9 | Uses a connector that has its own view | The view is drawn in the chat and works; it asks before it changes anything, and reaches nothing of Polaris | `polar-tour.e2e`, `app-route.test`, `app-shared.test` | built |

## 4. Code

| Id | The person | What must happen | Test | State |
| --- | --- | --- | --- | --- |
| D1 | Starts a session and types at once | Nothing says "Starting"; the prompt arrives whole, however long | `polar-code.e2e` | built |
| D2 | Presses Esc or Stop | The model call ends within five seconds and the next message works | `polar-code.e2e` | built |
| D3 | Opens the session on another device | The whole conversation is there, and both can write | `polar-code.e2e` | built |
| D4 | Starts two sessions together | Both work | `session-commands.test` | built |
| D5 | Opens a file, edits it, selects lines and points the agent at them | The agent gets those lines; neither side overwrites the other silently | `polar-tour.e2e` (edit, select, ask) | built |
| D6 | Runs several agents with subagents, terminals and ports | One screen shows what each is doing and which one needs them | `polar-tour.e2e` | built |
| D7 | Splits, moves, pins and reopens tabs, and reloads | Everything is where it was | `polar-tour.e2e` (split and reload) | built |
| D8 | Commits, opens the pull request, reads its checks and comments | All from the session | `review.e2e` | built |
| D9 | Works on a server signed in as root | The tools run; a flag they refuse as root never ends the session | `clis.e2e` | built |

## 5. Code review

| Id | The person | What must happen | Test | State |
| --- | --- | --- | --- | --- |
| R1 | Opens a pull request | It is reviewed once per push, on GitHub and in Polaris | `review.e2e` | built |
| R2 | Replies to a comment, or resolves it | Polar answers there, and does not raise it again | `review.e2e` | built |
| R3 | Pushes while a review runs | The old review is replaced, never both posted | `review.e2e`, `superseded-review.test` | built |
| R4 | Asks for the findings to be fixed | The fixes are pushed to the same branch | `review.e2e` | built |

## 6. Polar as a gateway

| Id | The person | What must happen | Test | State |
| --- | --- | --- | --- | --- |
| G1 | Creates an app with a ChatGPT account and a DeepSeek key, in that order, with a limit | Its key reaches only those two, in that order, and stops at the limit | `gateway.e2e` | built |
| G2 | Names the model in code, or leaves it on automatic | Both work, and the answer says which model gave it | `gateway.e2e` | built |
| G3 | Points the OpenAI, Anthropic, Gemini or Ollama library at it | It works with no change but the address and the key | `gateway.e2e`, `libraries.yml` | built |
| G4 | Uses it from an address of before | It still works | `gateway.e2e` | built |

## 7. Safety that no case may break

| Id | What must never happen | Test |
| --- | --- | --- |
| S1 | A secret reaches a model, a log, an answer or another person | `polar-code.e2e` keeps what the model was sent |
| S2 | Text from a web page, a file or another agent is obeyed as if the person had written it | unit tests of each source |
| S3 | A rule of the AI firewall is skipped by any route, the night included | `gateway.e2e` |
| S4 | Somebody reads or steers a session that is not theirs | unit tests of each route |
| S5 | An always-on agent, a night task or a gateway app passes its limit | `limits.e2e` (always-on agent, its screen, gateway app), `night.e2e` (night task) |
| S6 | A session in Chat works without the repository's rules, the agent's permissions or the person's hooks it has in the terminal | `pipe-commands.test`, `switch.e2e` (its tools) |
