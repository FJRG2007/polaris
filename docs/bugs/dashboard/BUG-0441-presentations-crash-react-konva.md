# BUG-0441: Every presentation view crashed with "react-konva requires React 19.3"

- Area: Office (slides), Drive viewer
- Status: Fixed, watching
- Reported: 2026-12-22 (owner, opening a .pptx from Drive)
- Where: `dashboard/packages/genoffice-slides/package.json`

## Seen

Opening a presentation showed "This page stopped working" with
"react-konva requires React 19.3 or later within React 19".

## Why

The App Router runs the React that Next ships with (19.2 canary on Next 15.5),
not the 19.3.1 in package.json. A dependency bump moved react-konva to 19.3.2,
which throws at import under any React older than 19.3.

## Fix

react-konva pinned to 19.2.7, the line for React 19.2. A build test compares
react-konva's minor with the React Next actually runs, so the next bump that
gets ahead of it fails in CI: `apps/web/test/build/react-konva-matches-next-react.test.ts`.

## How to keep it from coming back

A renderer that checks React's version must match the React Next runs, not
the one in package.json.
