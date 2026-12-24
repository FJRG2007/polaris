# BUG-0292: Details on a device plugin opened the plugin instead of its page

- **Area:** Device plugins
- **Status:** Fixed, watching
- **Reported:** 2026-12-03, by the owner, after asking for it several times
- **Fixed in:** this change

## What happened

In Settings > Device plugins (and on the Marketplace's plugins shelf), Details
in a plugin's card menu went to the same place as Open on the card. A Polaris
app's Details opens its listing; a plugin's opened the plugin.

## Why

The plugin had one page, `/account/plugins/<id>`, and both entries linked to it
(`hrefOf` in `plugins-view.tsx`). The 2026-11-27 rework (6476602cb8) gave that
page an app listing's sections, but put the plugin's settings, device view and
profiles on it too, so the one address was both pages and Details had nowhere
else to go.

## Fix

Two pages, as an app has:

- `/account/plugins/<id>` (Open, the card, the launcher, search results and
  every `#setting-...` link): the plugin itself - status, the app's actions for
  it, on/off and its settings - with Details in its action row. A plugin that
  is not installed has nothing to open, so this address draws its store page.
- `/account/plugins/<id>/details` (Details): the store page - Open, install or
  update, Settings, Uninstall, screenshots, What's new, Permissions and
  Information, which now also lists the systems it ships for and the devices
  it drives.

Covered by `test/account/plugin-page-sections.test.tsx` and
`test/account/plugin-store-cards.test.tsx`.
