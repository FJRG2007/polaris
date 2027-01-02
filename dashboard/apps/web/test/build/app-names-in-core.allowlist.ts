/**
 * What core may still name of an optional app, file by file, token by token,
 * with the exact count and why (`test/build/app-boundaries.test.ts`). A new
 * mention fails, and so does one removed without taking its line off, so this
 * list only ever shrinks. Never add a line to make a new feature pass: move the
 * thing into the app's manifest instead (docs/building-apps.md#core-never-names-an-app).
 *
 * Tokens: `id:` an app id, `route:` a route prefix its bundle serves, `perm:` a
 * permission its manifest checks, `ns:` one of its i18n namespaces.
 */

// --- Generic host plumbing: stays ------------------------------------------

/** The image needs one route file per route root; each only hands the request to the app's bundle. */
const BRIDGE = "host plumbing: the Next.js route bridge the image keeps for the app's own route root, which only hands the request to its bundle (held by test/build/app-packages.test.ts)";
/** Lists held equal to the image's route tree by their own tests. */
const ROUTE_TREE = "host plumbing: a mirror of the image's route tree (firewall own paths, screens outside the shell), held equal to src/app by its own test";

// --- Not the app: the same word for something core owns ---------------------

const HOME = "not told apart yet: `home` is the Places app's id and also the Overview's own id, `/home`, a rail category and the phone's Home tab";
const LIMIT_CLOSES = "the app is closed to an account whose access limit on it names nothing, as Analytics is; until limits come from the manifest";
const PLACES_CORE = "not the app: core's own UPS, NAS and machine pages under `/places`, which outlive the Places app";
const GUEST_LINK = "not the app: `/k` is also core's own guest-link address, where somebody with a review board link reads it (`app/k`)";
const TRANSLATE_WORD = "not the app: the editors' and Chat's own Translate command, and Polar's `translate` usage surface";
const CALENDAR_WORD = "not the app: a connection flow, a provider API id, a mail invite, a task view, a rail category or a search word named `calendar`";
const WORD = "not the app: the same word for something else - a private DNS suffix, a sub-agent role, a connector category, a home directory, a sign-in flag";
const NATIVE = "native: Cloud servers and Security scans are screens of Servers on every Polaris (`native-apps.ts`), never installed or uninstalled";

// --- Backlog: moves to the app's manifest, each with its mechanism ----------
const MONITORS = "core's Watch monitors also answer to whoever manages status pages, the app built on them; until monitor access comes from the app's manifest";

const PERMISSION = "backlog: a permission still built into core's PERMISSIONS and the tables typed over it (STILL_IN_CORE in test/apps/app-permissions-not-in-core.test.ts); it leaves with the app's permissionDefs under the same key, so stored roles, keys and grants keep working";
const SCOPES = "backlog: the key picker's, MCP scope table's and core permission table's rows for a permission still in core; they leave with it";
const OVERVIEW = "backlog: the Calendar and Places Overview cards are built-in cards drawn in the browser; they move to the app's bundle `overviewWidgets` once app cards can be default and browser-drawn (BUG-0229 part 2)";
const LOGOS = "backlog: `assets.logo` in the manifest, served from the app's bundle, replacing the shared logo set (BUG-0228)";
const PRESETS = "backlog: a `presets` manifest field the setup wizard and the rail presets read (BUG-0228)";
const PHONE = "backlog: a `phoneTab` manifest field for the phone bar's first choices (BUG-0228)";
const ARCADE_CALLS = "backlog: Games played inside a call are drawn by Chat; they move to a chat activity surface the arcade bundle registers";
const GAME_RUNTIMES = "backlog: the game-servers internal runtimes (`ownedBy`), which move with the app's own catalog of runtimes";
const CRM_HOST = "backlog: the CRM's link into Calendar's booking page; it moves to the Calendar manifest's `integrations` once a cross-app link surface exists";
const GAME_TV = "backlog: a game on a Polaris TV (`lib/tv/show`): the TV page frames the Games app's own `/play/tv`, and the sender and every TV request ask for its permission; both move to the app's `tvGames` once show kinds are an app surface";
const TRANSFER = "backlog: ownership transfer (`lib/transfer`) names this app's pages and permission; they move to the app's manifest once transfer adapters are an app surface";
const CORE_TEST = "backlog: a core test of the granular permission rules that uses Hospitality's keys as its example; it moves to the app's own tests";
const NOTICE_RECORDS = "backlog: an automation's \"When tapped, open\" offers Places records by the app's id; it moves to a `noticeRecords` manifest surface once another app has records to offer";
const LINK_FLOW = "backlog: where linking a calendar account lands (`/calendar`); it moves to a `connections` entry in the Calendar manifest that names its own return page";

export const CORE_MENTIONS: Readonly<Record<string, Readonly<Record<string, readonly [number, string]>>>> = {
    "apps/web/src/app/(app)/access-actions.ts": { "route:/places": [1, PLACES_CORE] },
    "apps/web/src/app/(app)/account/cli/cli-approve-view.tsx": { "perm:calendar.use": [1, PERMISSION], "perm:games.manage": [1, PERMISSION], "perm:games.moderate": [1, PERMISSION], "perm:games.read": [1, PERMISSION], "perm:home.control": [1, PERMISSION], "perm:home.manage": [1, PERMISSION], "perm:home.read": [1, PERMISSION] },
    "apps/web/src/app/(app)/account/downloads/tv-offer.tsx": { "id:home": [2, HOME] },
    "apps/web/src/app/(app)/account/plugins/plugin-icons.tsx": { "id:calendar": [1, LOGOS], "id:home": [1, HOME] },
    "apps/web/src/app/(app)/admin/domains/domains-view.tsx": { "id:home": [2, HOME] },
    "apps/web/src/app/(app)/admin/uploads/actions.ts": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/admin/uploads/data.ts": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/apps/installed/[id]/installed-screen.tsx": { "perm:games.manage": [2, PERMISSION], "perm:games.read": [1, PERMISSION] },
    "apps/web/src/app/(app)/apps/installed/[id]/tabs.ts": { "perm:games.console": [6, PERMISSION], "perm:games.manage": [7, PERMISSION], "perm:games.moderate": [2, PERMISSION], "perm:games.read": [5, PERMISSION] },
    "apps/web/src/app/(app)/apps/servers/[serverId]/server-detail.tsx": { "route:/places": [1, PLACES_CORE] },
    "apps/web/src/app/(app)/apps/servers/cloud/[[...path]]/page.tsx": { "id:cloud-servers": [1, BRIDGE], "route:/apps/servers/cloud": [1, BRIDGE] },
    "apps/web/src/app/(app)/apps/servers/security/[[...path]]/page.tsx": { "id:security-scans": [1, BRIDGE], "route:/apps/servers/security": [1, BRIDGE] },
    "apps/web/src/app/(app)/apps/servers/virtual-machines/[[...path]]/page.tsx": { "id:virtual-machines": [1, BRIDGE], "route:/apps/servers/virtual-machines": [1, BRIDGE] },
    "apps/web/src/app/(app)/automations/actions.ts": { "id:home": [1, NOTICE_RECORDS] },
    "apps/web/src/app/(app)/calendar/[[...path]]/page.tsx": { "id:calendar": [1, BRIDGE], "route:/calendar": [1, BRIDGE] },
    "apps/web/src/app/(app)/chat/activity-card-actions.ts": { "id:arcade": [4, ARCADE_CALLS], "perm:arcade.calls": [5, PERMISSION] },
    "apps/web/src/app/(app)/chat/call-activity-actions.ts": { "id:arcade": [1, ARCADE_CALLS], "perm:arcade.calls": [1, PERMISSION] },
    "apps/web/src/app/(app)/chat/game-lobby.tsx": { "route:/games": [1, ARCADE_CALLS] },
    "apps/web/src/app/(app)/chat/game-server-card-actions.ts": { "perm:games.read": [2, PERMISSION] },
    "apps/web/src/app/(app)/chat/lobby-actions.ts": { "id:arcade": [1, ARCADE_CALLS], "perm:arcade.calls": [1, PERMISSION] },
    "apps/web/src/app/(app)/chat/message-menu.tsx": { "id:translate": [1, TRANSLATE_WORD] },
    "apps/web/src/app/(app)/chat/room-actions.ts": { "id:arcade": [1, ARCADE_CALLS], "perm:arcade.calls": [1, PERMISSION], "perm:arcade.open": [1, PERMISSION] },
    "apps/web/src/app/(app)/crm/[[...path]]/page.tsx": { "id:crm": [1, BRIDGE], "route:/crm": [1, BRIDGE] },
    "apps/web/src/app/(app)/finance/[[...path]]/page.tsx": { "id:finance": [1, BRIDGE], "route:/finance": [1, BRIDGE] },
    "apps/web/src/app/(app)/game-servers/[[...path]]/page.tsx": { "id:game-servers": [1, BRIDGE], "route:/apps/games": [1, BRIDGE] },
    "apps/web/src/app/(app)/games/[[...path]]/page.tsx": { "id:arcade": [1, BRIDGE], "route:/games": [1, BRIDGE] },
    "apps/web/src/app/(app)/games/lobby/[sessionId]/page.tsx": { "perm:arcade.open": [1, PERMISSION] },
    "apps/web/src/app/(app)/home/actions.ts": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/home/app-widget-actions.ts": { "id:home": [5, HOME] },
    "apps/web/src/app/(app)/home/app-widget-card.tsx": { "id:home": [2, HOME] },
    "apps/web/src/app/(app)/home/app-widget-setup.tsx": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/home/app-widgets.tsx": { "id:home": [2, HOME] },
    "apps/web/src/app/(app)/home/customize-dialog.tsx": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/home/customize-rows.tsx": { "id:home": [3, HOME] },
    "apps/web/src/app/(app)/home/home-polls.ts": { "route:/api/home": [2, OVERVIEW] },
    "apps/web/src/app/(app)/home/overview-grid.tsx": { "id:calendar": [1, OVERVIEW], "id:home": [2, HOME] },
    "apps/web/src/app/(app)/home/page.tsx": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/home/shortcut-picker.tsx": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/home/widget-card.tsx": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/home/widget-names.ts": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/home/widgets/account.tsx": { "id:home": [2, HOME] },
    "apps/web/src/app/(app)/home/widgets/calendar.tsx": { "id:home": [1, HOME], "route:/calendar": [1, OVERVIEW] },
    "apps/web/src/app/(app)/home/widgets/dns-blocker.tsx": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/home/widgets/infrastructure.tsx": { "id:home": [8, HOME] },
    "apps/web/src/app/(app)/home/widgets/mail.tsx": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/home/widgets/personal.tsx": { "id:home": [4, HOME] },
    "apps/web/src/app/(app)/home/widgets/polar.tsx": { "id:home": [1, HOME] },
    "apps/web/src/app/(app)/hospitality/[[...path]]/page.tsx": { "id:hospitality": [1, BRIDGE], "route:/hospitality": [1, BRIDGE] },
    "apps/web/src/app/(app)/mail/spam-reason.ts": { "id:home": [3, HOME] },
    "apps/web/src/app/(app)/places/[[...path]]/page.tsx": { "id:home": [1, BRIDGE], "route:/places": [1, BRIDGE] },
    "apps/web/src/app/(app)/places/machines/[kind]/[id]/machine-detail-view.tsx": { "route:/places": [1, PLACES_CORE] },
    "apps/web/src/app/(app)/places/machines/[kind]/[id]/page.tsx": { "route:/places": [2, PLACES_CORE] },
    "apps/web/src/app/(app)/places/machines/page.tsx": { "perm:home.read": [1, PERMISSION] },
    "apps/web/src/app/(app)/places/nas/[connectionId]/nas-detail-view.tsx": { "route:/places": [1, PLACES_CORE] },
    "apps/web/src/app/(app)/places/nas/actions.ts": { "route:/places": [1, PLACES_CORE] },
    "apps/web/src/app/(app)/places/nas/page.tsx": { "perm:home.read": [1, PERMISSION], "route:/places": [2, PLACES_CORE] },
    "apps/web/src/app/(app)/places/ups/[upsId]/ups-detail-view.tsx": { "route:/places": [2, PLACES_CORE] },
    "apps/web/src/app/(app)/places/ups/page.tsx": { "route:/places": [2, PLACES_CORE] },
    "apps/web/src/app/(app)/places/ups/ups-analytics.tsx": { "route:/places": [2, PLACES_CORE] },
    "apps/web/src/app/(app)/places/ups/ups-list-view.tsx": { "route:/places": [3, PLACES_CORE] },
    "apps/web/src/app/(app)/polar/settings/polar-usage.tsx": { "id:translate": [1, TRANSLATE_WORD] },
    "apps/web/src/app/(app)/remote-desktops/[[...path]]/page.tsx": { "id:remote-desktops": [1, BRIDGE], "route:/remote-desktops": [1, BRIDGE] },
    "apps/web/src/app/(app)/status-pages/[[...path]]/page.tsx": { "id:status-pages": [1, BRIDGE], "route:/status-pages": [1, BRIDGE] },
    "apps/web/src/app/(app)/tasks/list-view.tsx": { "id:calendar": [1, CALENDAR_WORD] },
    "apps/web/src/app/(app)/transfer-actions.ts": { "route:/apps/games": [1, TRANSFER], "route:/remote-desktops": [1, TRANSFER] },
    "apps/web/src/app/(app)/translate/[[...path]]/page.tsx": { "id:translate": [1, BRIDGE], "route:/translate": [1, BRIDGE] },
    "apps/web/src/app/api/mobile/doors/[deviceId]/open/route.ts": { "perm:home.control": [2, PERMISSION] },
    "apps/web/src/app/api/mobile/doors/route.ts": { "perm:home.read": [1, PERMISSION] },
    "apps/web/src/app/api/polar/chat/route.ts": { "perm:translate.use": [1, PERMISSION] },
    "apps/web/src/app/api/polar/widgets/translate/route.ts": { "perm:translate.use": [1, PERMISSION] },
    "apps/web/src/app/cal/[[...path]]/page.tsx": { "id:calendar": [2, BRIDGE], "route:/cal": [1, BRIDGE] },
    "apps/web/src/app/hospitality-link/[[...path]]/page.tsx": { "id:hospitality": [1, BRIDGE], "route:/hospitality-link": [2, BRIDGE] },
    "apps/web/src/app/hospitality-link/manifest.webmanifest/route.ts": { "route:/hospitality-link": [3, BRIDGE] },
    "apps/web/src/app/k/[[...path]]/page.tsx": { "id:home": [2, BRIDGE], "route:/k": [3, BRIDGE] },
    "apps/web/src/app/play/[[...path]]/page.tsx": { "id:arcade": [1, BRIDGE], "route:/play": [1, BRIDGE] },
    "apps/web/src/app/status/[[...path]]/page.tsx": { "id:status-pages": [2, BRIDGE], "route:/status": [1, BRIDGE] },
    "apps/web/src/app/tv-show/tv-show-view.tsx": { "route:/play": [1, GAME_TV] },
    "apps/web/src/app/wall/[[...path]]/page.tsx": { "id:home": [1, BRIDGE], "route:/wall": [1, BRIDGE] },
    "apps/web/src/components/automations/notice-open-fields.tsx": { "id:home": [1, NOTICE_RECORDS] },
    "apps/web/src/components/app-mark.tsx": { "id:arcade": [1, LOGOS], "id:calendar": [1, LOGOS], "id:cloud-servers": [1, LOGOS], "id:crm": [1, LOGOS], "id:game-servers": [1, LOGOS], "id:home": [1, HOME], "id:hospitality": [1, LOGOS], "id:security-scans": [1, LOGOS], "id:status-pages": [1, LOGOS], "id:translate": [1, LOGOS], "id:finance": [1, LOGOS], "id:remote-desktops": [1, LOGOS] },
    "apps/web/src/components/mcp-scope-checklist.tsx": { "id:calendar": [1, CALENDAR_WORD], "id:home": [1, HOME] },
    "apps/web/src/components/model-keys/add-connection.tsx": { "id:home": [4, HOME] },
    "apps/web/src/components/model-keys/connection-hub.tsx": { "id:home": [1, HOME] },
    "apps/web/src/components/model-keys/model-keys-view.tsx": { "id:home": [2, HOME] },
    "apps/web/src/components/phone-tabs.tsx": { "id:calendar": [1, PHONE], "id:home": [1, HOME] },
    "apps/web/src/components/polar/reviews/board-screen.tsx": { "route:/k": [1, GUEST_LINK] },
    "apps/web/src/components/polar/rules/rule-log.tsx": { "id:translate": [1, TRANSLATE_WORD] },
    "apps/web/src/lib/access/sharing-service.ts": { "perm:home.manage": [1, PERMISSION], "route:/places": [2, PLACES_CORE] },
    "apps/web/src/lib/agents/connect-options.ts": { "id:home": [1, WORD] },
    "apps/web/src/lib/api-key-scopes.ts": { "id:arcade": [1, SCOPES], "id:calendar": [1, SCOPES], "id:crm": [1, SCOPES], "id:home": [1, HOME], "id:status-pages": [1, SCOPES], "id:translate": [1, SCOPES], "perm:arcade.calls": [3, PERMISSION], "perm:arcade.open": [3, PERMISSION], "perm:calendar.use": [3, PERMISSION], "perm:crm.use": [3, PERMISSION], "perm:games.console": [4, PERMISSION], "perm:games.manage": [4, PERMISSION], "perm:games.moderate": [4, PERMISSION], "perm:games.read": [5, PERMISSION], "perm:home.control": [4, PERMISSION], "perm:home.manage": [4, PERMISSION], "perm:home.read": [5, PERMISSION], "perm:status.manage": [3, PERMISSION], "perm:translate.use": [3, PERMISSION] },
    "apps/web/src/lib/app-aliases.ts": { "id:cloud-servers": [1, NATIVE], "id:home": [1, HOME] },
    "apps/web/src/lib/apps.ts": { "id:calendar": [2, CALENDAR_WORD], "id:home": [2, HOME], "route:/apps/servers/cloud": [1, NATIVE], "route:/apps/servers/security": [1, NATIVE] },
    "apps/web/src/lib/apps/catalog.ts": { "id:game-servers": [5, GAME_RUNTIMES], "id:home": [5, HOME] },
    "apps/web/src/lib/apps/install-access.ts": { "perm:games.console": [1, PERMISSION], "perm:games.manage": [2, PERMISSION], "perm:games.moderate": [1, PERMISSION], "perm:games.read": [1, PERMISSION] },
    "apps/web/src/lib/apps/install-sharing.ts": { "perm:games.manage": [2, PERMISSION], "perm:games.moderate": [1, PERMISSION], "perm:games.read": [4, PERMISSION] },
    "apps/web/src/lib/apps/installed-nav.ts": { "perm:games.read": [1, PERMISSION] },
    "apps/web/src/lib/apps/native-apps.ts": { "id:cloud-servers": [1, NATIVE], "id:security-scans": [1, NATIVE], "route:/apps/servers/cloud": [1, NATIVE], "route:/apps/servers/security": [1, NATIVE] },
    "apps/web/src/lib/arcade/pad-route.ts": { "perm:arcade.open": [1, PERMISSION] },
    "apps/web/src/lib/backup-access/relay.ts": { "id:home": [3, HOME] },
    "apps/web/src/lib/backup-access/service.ts": { "id:home": [4, HOME] },
    "apps/web/src/lib/chat/activity-card.ts": { "route:/games": [1, ARCADE_CALLS] },
    "apps/web/src/lib/chat/game-links.ts": { "perm:games.read": [1, PERMISSION] },
    "apps/web/src/lib/connections/dropbox.ts": { "id:calendar": [1, CALENDAR_WORD] },
    "apps/web/src/lib/connections/google-api-health.ts": { "id:calendar": [1, CALENDAR_WORD] },
    "apps/web/src/lib/connections/link-flow.ts": { "id:calendar": [6, CALENDAR_WORD], "route:/calendar": [1, LINK_FLOW] },
    "apps/web/src/lib/connections/microsoft.ts": { "id:calendar": [2, CALENDAR_WORD] },
    "apps/web/src/lib/connections/oauth.ts": { "id:calendar": [1, CALENDAR_WORD] },
    "apps/web/src/lib/crm-host.ts": { "perm:calendar.use": [2, PERMISSION], "perm:crm.use": [1, PERMISSION], "route:/calendar": [1, CRM_HOST] },
    "apps/web/src/lib/deck/scopes.ts": { "perm:calendar.use": [1, PERMISSION], "perm:games.manage": [1, PERMISSION], "perm:games.moderate": [1, PERMISSION], "perm:games.read": [1, PERMISSION], "perm:home.control": [1, PERMISSION], "perm:home.manage": [1, PERMISSION], "perm:home.read": [1, PERMISSION] },
    "apps/web/src/lib/desktop-bridge.ts": { "id:home": [1, HOME] },
    "apps/web/src/lib/documents/reader.ts": { "id:translate": [1, TRANSLATE_WORD] },
    "apps/web/src/lib/google-calendar/service.ts": { "id:calendar": [2, CALENDAR_WORD] },
    "apps/web/src/lib/invite-service.ts": { "perm:games.manage": [1, PERMISSION] },
    "apps/web/src/lib/keep-call.ts": { "route:/cal": [1, ROUTE_TREE], "route:/hospitality-link": [1, ROUTE_TREE], "route:/k": [1, ROUTE_TREE], "route:/play": [1, ROUTE_TREE], "route:/status": [1, ROUTE_TREE], "route:/wall": [1, ROUTE_TREE] },
    "apps/web/src/lib/machines/machine-links.ts": { "route:/places": [1, PLACES_CORE] },
    "apps/web/src/lib/mail/ses.ts": { "id:calendar": [1, CALENDAR_WORD] },
    "apps/web/src/lib/mail/types.ts": { "id:calendar": [1, CALENDAR_WORD] },
    "apps/web/src/lib/mcp/scope-table.ts": { "id:calendar": [4, SCOPES], "id:home": [8, HOME], "perm:arcade.calls": [1, PERMISSION], "perm:arcade.open": [1, PERMISSION], "perm:calendar.use": [4, PERMISSION], "perm:crm.use": [1, PERMISSION], "perm:games.console": [1, PERMISSION], "perm:games.manage": [2, PERMISSION], "perm:games.moderate": [2, PERMISSION], "perm:games.read": [2, PERMISSION], "perm:home.control": [2, PERMISSION], "perm:home.manage": [2, PERMISSION], "perm:home.read": [3, PERMISSION], "perm:status.manage": [1, PERMISSION], "perm:translate.use": [1, PERMISSION] },
    "apps/web/src/lib/monitors/access.ts": { "perm:status.manage": [1, MONITORS] },
    "apps/web/src/lib/monitors/alerts.ts": { "perm:status.manage": [1, MONITORS] },
    "apps/web/src/lib/network-service.ts": { "id:home": [3, HOME] },
    "apps/web/src/lib/notifications/notice-target.ts": { "id:home": [2, HOME] },
    "apps/web/src/lib/overview/catalog.ts": { "id:calendar": [3, OVERVIEW], "perm:calendar.use": [1, PERMISSION], "perm:games.read": [1, PERMISSION], "route:/calendar": [1, OVERVIEW], "route:/places": [1, OVERVIEW] },
    "apps/web/src/lib/overview/empty-cards.ts": { "id:calendar": [1, OVERVIEW] },
    "apps/web/src/lib/overview/features.ts": { "id:calendar": [1, OVERVIEW] },
    "apps/web/src/lib/overview/overview-service.ts": { "id:calendar": [4, OVERVIEW], "perm:calendar.use": [1, PERMISSION], "perm:games.read": [1, PERMISSION] },
    "apps/web/src/lib/places/place-filing.ts": { "perm:home.manage": [1, PERMISSION] },
    "apps/web/src/lib/polar/claude-subscription/server-runtime.ts": { "id:home": [1, WORD] },
    "apps/web/src/lib/polar/connectors/catalog.ts": { "id:finance": [2, WORD] },
    "apps/web/src/lib/polar/greeting.ts": { "id:calendar": [1, CALENDAR_WORD], "id:home": [1, HOME] },
    "apps/web/src/lib/polar/intents/detect.ts": { "id:translate": [3, TRANSLATE_WORD] },
    "apps/web/src/lib/polar/intents/light.ts": { "id:translate": [3, TRANSLATE_WORD] },
    "apps/web/src/lib/polar/intents/run.ts": { "id:translate": [2, TRANSLATE_WORD] },
    "apps/web/src/lib/polar/usage.ts": { "id:translate": [1, TRANSLATE_WORD] },
    "apps/web/src/lib/polaris-parts.ts": { "id:home": [2, HOME] },
    "apps/web/src/lib/presence-activity/recent.ts": { "id:arcade": [1, ARCADE_CALLS] },
    "apps/web/src/lib/presence-activity/service.ts": { "id:arcade": [1, ARCADE_CALLS], "perm:arcade.calls": [1, PERMISSION] },
    "apps/web/src/lib/session.ts": { "id:home": [1, LIMIT_CLOSES] },
    "apps/web/src/lib/setup/setup-wizard.ts": { "id:calendar": [2, PRESETS], "id:crm": [2, PRESETS], "id:game-servers": [2, PRESETS], "id:home": [2, HOME], "id:status-pages": [2, PRESETS] },
    "apps/web/src/lib/setup/sidebar-presets.ts": { "id:calendar": [1, PRESETS], "id:home": [3, HOME], "id:status-pages": [1, PRESETS] },
    "apps/web/src/lib/transfer/adapters/computer.ts": { "perm:remote-desktops.manage": [1, TRANSFER] },
    "apps/web/src/lib/transfer/adapters/group.ts": { "perm:remote-desktops.manage": [1, TRANSFER] },
    "apps/web/src/lib/translate/server-engines.ts": { "id:translate": [1, TRANSLATE_WORD] },
    "apps/web/src/lib/translate/server-media.ts": { "id:translate": [3, TRANSLATE_WORD] },
    "apps/web/src/lib/tv/show/service.ts": { "perm:arcade.open": [2, GAME_TV] },
    "apps/web/src/lib/unas-alerts.ts": { "route:/places": [1, PLACES_CORE] },
    "apps/web/src/lib/ups/ups-service.ts": { "route:/places": [3, PLACES_CORE] },
    "packages/cli/src/commands/open.ts": { "id:home": [1, HOME] },
    "packages/core/src/automation-graph.test.ts": { "id:home": [1, HOME] },
    "packages/core/src/device-plugins.ts": { "id:home": [1, HOME] },
    "packages/core/src/entity-match.ts": { "id:calendar": [1, CALENDAR_WORD], "id:home": [1, HOME] },
    "packages/core/src/environment-promotion.ts": { "id:home": [1, HOME] },
    "packages/core/src/games-catalog.ts": { "id:game-servers": [1, GAME_RUNTIMES] },
    "packages/core/src/granular-permissions.test.ts": { "id:hospitality": [2, CORE_TEST], "perm:hospitality.use": [1, CORE_TEST], "perm:hospitality.manage": [1, CORE_TEST], "perm:hospitality.menu.read": [3, CORE_TEST], "perm:hospitality.orders.write": [1, CORE_TEST], "perm:hospitality.refunds": [1, CORE_TEST], "perm:hospitality.menu.write": [2, CORE_TEST], "perm:hospitality.cash.write": [1, CORE_TEST], "perm:hospitality.settings.write": [1, CORE_TEST] },
    "packages/core/src/minors.ts": { "perm:arcade.calls": [1, PERMISSION], "perm:arcade.open": [1, PERMISSION], "perm:calendar.use": [1, PERMISSION], "perm:crm.use": [1, PERMISSION], "perm:games.console": [1, PERMISSION], "perm:games.manage": [1, PERMISSION], "perm:games.moderate": [1, PERMISSION], "perm:games.read": [1, PERMISSION], "perm:home.control": [1, PERMISSION], "perm:home.manage": [1, PERMISSION], "perm:home.read": [1, PERMISSION], "perm:status.manage": [1, PERMISSION], "perm:translate.use": [1, PERMISSION] },
    "packages/core/src/permissions.ts": { "id:arcade": [2, SCOPES], "id:calendar": [1, SCOPES], "id:crm": [1, SCOPES], "id:game-servers": [4, SCOPES], "id:home": [3, HOME], "id:status-pages": [1, SCOPES], "id:translate": [1, SCOPES], "perm:arcade.calls": [5, PERMISSION], "perm:arcade.open": [5, PERMISSION], "perm:calendar.use": [4, PERMISSION], "perm:crm.use": [4, PERMISSION], "perm:games.console": [6, PERMISSION], "perm:games.manage": [5, PERMISSION], "perm:games.moderate": [6, PERMISSION], "perm:games.read": [9, PERMISSION], "perm:home.control": [5, PERMISSION], "perm:home.manage": [3, PERMISSION], "perm:home.read": [5, PERMISSION], "perm:status.manage": [2, PERMISSION], "perm:translate.use": [4, PERMISSION] },
    "packages/core/src/policy-templates.ts": { "perm:calendar.use": [1, PERMISSION], "perm:games.console": [2, PERMISSION], "perm:games.manage": [2, PERMISSION], "perm:games.moderate": [2, PERMISSION], "perm:games.read": [1, PERMISSION], "perm:home.control": [2, PERMISSION], "perm:home.manage": [3, PERMISSION], "perm:home.read": [1, PERMISSION], "perm:status.manage": [1, PERMISSION] },
    "packages/core/src/provider-api-errors.ts": { "id:calendar": [2, CALENDAR_WORD] },
    "packages/core/src/resources.ts": { "perm:games.console": [1, PERMISSION], "perm:games.manage": [2, PERMISSION], "perm:games.moderate": [2, PERMISSION], "perm:games.read": [2, PERMISSION] },
    "packages/core/src/schemas/host.ts": { "id:home": [2, HOME] },
    "packages/core/src/schemas/notifications.ts": { "route:/apps/servers/security": [4, NATIVE], "route:/places": [12, PLACES_CORE] },
    "packages/core/src/schemas/overview.ts": { "id:calendar": [2, OVERVIEW] },
    "packages/core/src/schemas/quicklinks.ts": { "id:calendar": [1, CALENDAR_WORD] },
    "packages/core/src/schemas/tasks.ts": { "id:calendar": [1, CALENDAR_WORD] },
    "packages/core/src/service-templates.ts": { "id:home": [1, HOME] },
    "packages/core/src/site-host.ts": { "id:home": [1, WORD] },
    "packages/core/src/subagent-models.ts": { "id:translate": [2, WORD] },
    "packages/core/src/tv-compat/schema.ts": { "id:home": [2, HOME] },
    "packages/core/src/waf-own-paths.ts": { "id:calendar": [1, ROUTE_TREE], "id:crm": [1, ROUTE_TREE], "id:game-servers": [1, ROUTE_TREE], "id:home": [1, HOME], "id:hospitality": [1, ROUTE_TREE], "id:status-pages": [1, ROUTE_TREE], "id:translate": [1, ROUTE_TREE], "id:finance": [1, ROUTE_TREE], "id:remote-desktops": [1, ROUTE_TREE] },
    "packages/genoffice-docs/src/renderer/components/ContextMenu.tsx": { "id:translate": [2, TRANSLATE_WORD] },
    "packages/genoffice-docs/src/renderer/components/Ribbon.tsx": { "id:home": [5, HOME] },
    "packages/genoffice-docs/src/renderer/components/ribbon-tabs.tsx": { "id:translate": [2, TRANSLATE_WORD] },
    "packages/genoffice-markdown/src/renderer/ai/markdown-skill.ts": { "id:translate": [1, TRANSLATE_WORD] },
    "packages/genoffice-pdf/src/renderer/App.tsx": { "id:home": [4, HOME] },
    "packages/genoffice-slides/src/renderer/components/Ribbon.tsx": { "id:home": [6, HOME], "id:translate": [2, TRANSLATE_WORD] },
    "packages/genoffice-slides/src/renderer/components/ribbon-shared.tsx": { "id:translate": [1, TRANSLATE_WORD] },
    "packages/ui/src/shell/app-logo.tsx": { "id:cloud-servers": [1, LOGOS], "id:security-scans": [1, LOGOS], "id:status-pages": [1, LOGOS], "id:remote-desktops": [1, LOGOS] },
    "packages/ui/src/shell/product-mark.tsx": { "id:calendar": [1, LOGOS], "id:crm": [1, LOGOS], "id:hospitality": [1, LOGOS], "id:translate": [1, LOGOS] }
};
