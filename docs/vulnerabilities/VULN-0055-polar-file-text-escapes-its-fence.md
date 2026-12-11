---
id: VULN-0055
title: A document's text can close the fence Polar reads it in and speak as the person
status: fixed
severity: low
cwe: CWE-1427
stride: Tampering
location: dashboard/apps/web/src/lib/polar/attachments.ts
component: polar
reachability: AUTHENTICATED
exploitability: MODERATE
confidence: 80
discovered: 2026-11-29
last_seen: 2026-11-29
fixed: 2026-11-29
fix_commit:
---

## Summary
When the model cannot read a file as a file, Polar hands it the document's text
inside `<file name=... type=...>` and `</file>`, marked as data to read. A
document that itself contains `</file>` ended that fence early, so whatever
followed read as the person's own words rather than file contents.

## Root cause / data flow
`inlinePolarFiles` interpolated the extracted text (`documentText`, from a PDF,
Office file, text or JSON somebody received and attached) between the tags
without touching it.

## Impact
Prompt injection from a file somebody else wrote: instructions placed after a
`</file>` in a shared PDF are read outside the fence. The model's tools still
ask for approval where they always did; the fence is one of the layers that
tells the model what is data.

## Remediation
Every `</file` in the text is written as `<\/file` (`fenced()`), so the only
closing tag is Polar's own. Test: test/polar/attachments.test.ts, "keeps a
document's own text from closing the fence it is read inside" (failed before
the fix).

## History
- 2026-11-29: found in review of attachments.ts, fixed the same day.
