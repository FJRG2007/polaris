# BUG-0506: Every page in the desktop app crashed with "Application error"

- Area: Desktop app
- Status: Fixed
- Reported: 2026-12-30 (owner)
- Where: `dashboard/apps/web/src/lib/desktop-bridge.ts` (`answering`)

## Seen

After the 2026-12-30 update, every page of Polaris opened inside the desktop
app showed "Application error: a client-side exception has occurred". The same
pages in a browser worked. Telemetry: `TypeError: 'get' on proxy: property
'editing' is a read-only and non-configurable data property on the proxy target
but the proxy did not return its actual value`.

## Cause

An earlier fix the same night (1441d9d, for BUG about older apps answering a call
with nothing) wrapped the app's bridge, `window.polarisDesktop`, in a `Proxy`
that returned a wrapped copy of each nested object. The app exposes that bridge
through Electron's `contextBridge`, which freezes it. A Proxy over a frozen
object must return each property's own value (an invariant of the language), so
the first read of `editing` threw, inside the shell every page renders.

Its test used plain, unfrozen objects, so it passed. A browser has no bridge, so
the web never hit it.

## Fix

`answering` builds a plain object instead of a Proxy: wrapped calls, nested
objects wrapped the same way, other values read live from the bridge.

## Guard

`dashboard/apps/web/test/app/desktop-bridge-answers.test.ts` runs the wrapper
over a frozen bridge, the shape Electron hands the page, and checks it is not a
Proxy.

## Lesson

- Test a wrapper over the object as the real host gives it (frozen, from
  `contextBridge`), not a literal.
- Never put a `Proxy` over an object Polaris does not own.
- A change to the desktop bridge is a change to every page in the app: it ships
  only after it has been run inside the desktop app.
