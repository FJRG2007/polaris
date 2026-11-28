---
id: VULN-0053
title: Sealed and private chat text reaches Polar, the model provider and MCP chat tools
status: fixed
severity: medium
cwe: CWE-359
stride: Information Disclosure
location: dashboard/apps/web/src/lib/chat/apps-off.ts
component: chat/polar
reachability: AUTHENTICATED
exploitability: EASY
confidence: 90
discovered: 2026-11-28
last_seen: 2026-11-28
fixed: 2026-11-28
fix_commit:
---

## Summary
An end-to-end encrypted chat promises that its text never leaves its members' devices, and advanced chat privacy promises no Polar or app commands over the chat. Both were broken: Polar answered there, and a sealed chat's text was opened on the server and sent to the model provider.

## Root cause / data flow
- Sealed: where Polar had been added as a member, `sealed-messages.ts` handed every sealed send to `e2ee/sealed-polar.ts`, whose server-run MLS device decrypted the question and the conversation before it and passed them to the model.
- Advanced chat privacy: `answerPolarMention` only skipped the history; the question was still sent to the model. `runAppCommand` and the send never checked the switch.
- MCP: `chat_messages` read any conversation the caller is in, private ones included, and `chat_send` wrote to them.

## Impact
Any member could, with `@polar`, send a sealed chat's recent text to the server and the configured model provider, and anybody with a key holding `chat.use` could read a private chat's messages through MCP.

## Remediation
- `lib/chat/apps-off.ts` is the single rule (sealed or shielded), enforced at send, in `runAppCommand`, `answerPolarMention`, Approve / Try again, and in the MCP `chat_messages` / `chat_send` tools (membership checked first, so the refusal reveals nothing about a conversation the caller is not in).
- `sealed-polar.ts` never opens a question; adding Polar to a sealed chat is refused.
- Tests: `test/chat/apps-off/`, `test/chat/polar-calls.test.ts`, `test/chat/polar-mention.test.ts`, `test/chat/app-commands.test.ts`, `test/mcp/tools-chat.test.ts`.

## History
- 2026-11-28: found from BUG-0079 and fixed.
