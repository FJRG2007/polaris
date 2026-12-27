# BUG-0495: App names shown in another reader's language

- Area: Dashboard, apps catalog
- Status: Fixed
- Reported: 2026-12-27 (owner)
- Where: `dashboard/apps/web/src/components/app-bundles/runtime-apps-registrar.tsx`,
  `dashboard/apps/web/src/app/(app)/layout.tsx` (`heldRuntimeAppViews(locale)`),
  `dashboard/apps/web/src/lib/apps/runtime-apps.ts` (`registerRuntimeApps`)

## Seen

With the dashboard in English, the automations editor's "Add a node" listed
three apps in Spanish: "Calendario", "Hosting juegos", "Hostelería", next to
"CRM", "Places" and "Chat". All three are apps published after the image
(runtime apps), named from each manifest's `locales/es-ES.json`.

## Cause

`RuntimeAppsRegistrar` is a client component, and the app layout rendered it
with the catalog in the reader's language. A client component also renders on
the server, and its body called `registerRuntimeApps` there too.

That function writes process-wide registries: the catalog `findApp` reads, the
rail, and the core registries of automation steps, events and nodes, chat
commands, feeds, notification kinds and permission groups, each keyed with the
app's name. So every page rendered for a Spanish reader renamed those apps in
Spanish for every later reader of the same server process, until somebody else
loaded a page. Server actions read those registries outside any render
(`appStepViews`, `appEventViews`), which is how the editor got Spanish names.

## Fix

- The registrar writes nothing on the server. The server's catalog stays the
  English one `lib/apps/runtime-catalog.ts` registers for the whole process.
- In the browser it registers the English catalog while hydrating, so its first
  render matches the server's, then the reader's own words in a layout effect,
  before paint.
- The editor's node picker names an app's group from the browser's catalog,
  in the reader's words, instead of the English name the server sent.

## Every site

The registry is the one place the names were written; every reader of it was
affected. Before the fix that included the automations node picker, the rail's
runtime apps, notification kind groups in Account > Notifications, permission
groups, chat command lists and feed providers. Server-side readers now always
see English. Screens in the browser see the reader's language.

## Tests

- `dashboard/apps/web/test/apps/runtime-apps-registrar-locale.test.tsx`: a
  server render, with a Spanish catalog, registers nothing. It fails before the
  fix.
- `dashboard/apps/web/test/apps/runtime-apps-registrar-browser.test.tsx`: the
  browser registers English first, then the reader's language; an English
  reader stays English.
