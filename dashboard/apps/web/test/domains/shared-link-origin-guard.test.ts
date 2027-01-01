/**
 * A link someone copies, shares, sends or opens on another device is built on
 * the instance's public address, never on the name this browser reached it by.
 *
 * BUG-0360: a member invite read `polaris.local` on an instance with a Polaris
 * Cloud domain, and the same mistake sat in a dozen copy buttons that built
 * their link from `window.location.origin`. Opened on the LAN, that origin is a
 * name nobody outside the network can resolve. Shared links use `useAppUrl()`
 * (`@/components/app-url`, `hostUi.appUrl.useAppUrl()` in apps), which carries
 * the server's `appBaseUrl()`.
 *
 * Reading the page's own origin is still right for anything that stays in this
 * tab: a WebSocket, `postMessage`, a fetch, a passkey's relying party, LAN
 * detection. Every file that reads it is listed below with the reason and the
 * number of reads, so a new one has to be argued for here.
 */

import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = resolve(import.meta.dirname, "../../../..");
const ROOTS = ["apps", "packages"].flatMap((group) =>
    readdirSync(join(DASHBOARD, group))
        .map((name) => join(DASHBOARD, group, name, "src"))
        .filter((dir) => existsSync(dir))
);
const READ = /location\.(?:origin|host|hostname)\b/g;

const SAME_TAB = "fetched or compared by this same tab, nothing is shared";
const PASSKEY = "a passkey's relying party is the page's own host";
const WEBSOCKET = "WebSocket to the server this tab is connected to";
const MESSAGE = "postMessage target or origin check between frames of this page";
const DEEP_LINK = "open-in-app deep link back to the server this tab is on";
const LAN = "detects whether this tab reached Polaris on the LAN";
const FALLBACK = "fallback only; the page passes the public app URL";
const VENDORED = "vendored diagram editor, same-origin asset and link checks";

/** Path (from `dashboard/`) -> how many reads it holds and why they stay. */
const ALLOWED: Record<string, { count: number; reason: string }> = {
    "apps/web/src/components/polar/session-terminal-links.ts": {
        count: 1,
        reason: "opens a session's preview in a tab of this same browser"
    },
    "apps/extension/src/entrypoints/element-picker.ts": {
        count: 1,
        reason: "the one page a message to that same page is posted to"
    },
    "apps/extension/src/entrypoints/background.ts": {
        count: 1,
        reason: "runs inside the page a sign-in is typed on, to check it is still the same site"
    },
    "apps/remote-desktops/src/screens/help-screen.tsx": {
        count: 1,
        reason: "the address a copied link falls back to when the app URL does not answer"
    },
    "apps/remote-desktops/src/screens/support-view.tsx": {
        count: 1,
        reason: "the relay socket this tab dials"
    },
    "apps/web/src/app/(public)/h/invite-card.tsx": {
        count: 1,
        reason: "names the Polaris this page came from to the app on this same computer"
    },
    "apps/arcade/src/screens/game-frame.tsx": { count: 1, reason: MESSAGE },
    "apps/arcade/src/screens/phone-pad-bridge.tsx": {
        count: 1,
        reason: "fallback only; the pad link uses the app URL"
    },
    "apps/extension/src/entrypoints/autofill.ts": {
        count: 1,
        reason: "the visited site's origin, matched against saved logins"
    },
    "apps/extension/src/entrypoints/integrity.ts": { count: 2, reason: MESSAGE },
    "apps/extension/src/lib/polar-panel.ts": { count: 1, reason: MESSAGE },
    "apps/game-servers/src/screens/installed/use-console-stream.ts": {
        count: 1,
        reason: WEBSOCKET
    },
    "apps/hospitality/src/screens/device-offline.ts": {
        count: 1,
        reason: "warms the offline cache of this same page"
    },
    "apps/hospitality/src/screens/device-screens.tsx": {
        count: 1,
        reason: "LAN approve link for a till that works offline, on purpose"
    },
    "apps/hospitality/src/screens/lan-address.tsx": { count: 3, reason: LAN },
    "apps/remote-desktops/src/screens/engines.ts": { count: 1, reason: WEBSOCKET },
    "apps/web/src/app/(app)/account/downloads/tv-offer.tsx": { count: 1, reason: DEEP_LINK },
    "apps/web/src/app/(app)/account/security/passkeys-card.tsx": { count: 1, reason: PASSKEY },
    "apps/web/src/app/(app)/account/terminals/terminal-viewer.tsx": { count: 1, reason: WEBSOCKET },
    "apps/web/src/app/(app)/admin/domains/cloud-card.tsx": {
        count: 1,
        reason: "OAuth return to this same tab"
    },
    "apps/web/src/app/(app)/apps/deploy/terminal-panel.tsx": { count: 1, reason: WEBSOCKET },
    "apps/web/src/app/(app)/chat/call-address.ts": { count: 1, reason: WEBSOCKET },
    "apps/web/src/app/(app)/chat/call-control.tsx": { count: 2, reason: WEBSOCKET },
    "apps/web/src/app/(app)/chat/link-card.tsx": {
        count: 1,
        reason: "an embedded player must name the page hosting it"
    },
    "apps/web/src/app/(app)/chat/media-download.ts": { count: 1, reason: SAME_TAB },
    "apps/web/src/app/(app)/mail/message-body.tsx": {
        count: 4,
        reason: "the message frame and its same-origin checks"
    },
    "apps/web/src/app/(app)/mail/settings/general/general-view.tsx": {
        count: 1,
        reason: "registerProtocolHandler requires the page's own origin"
    },
    "apps/web/src/app/(app)/router/equipment/controller-panel.tsx": {
        count: 1,
        reason: "the controller runs on this same host; opened from this browser, never shared"
    },
    "apps/web/src/components/use-leave-warning.tsx": {
        count: 1,
        reason: "holds a click on a link to this same site, never builds one to share"
    },
    "apps/web/src/app/(app)/vault/settings/vault-passkeys.tsx": { count: 1, reason: PASSKEY },
    "apps/web/src/app/oauth/security-key/security-key-view.tsx": { count: 2, reason: PASSKEY },
    "apps/web/src/components/app-url.tsx": {
        count: 1,
        reason: "useAppUrl's own fallback outside a provider"
    },
    "apps/web/src/components/command-palette.tsx": { count: 1, reason: DEEP_LINK },
    "apps/web/src/components/connection-banner.tsx": {
        count: 1,
        reason: "names the address this tab is on, in the banner"
    },
    "apps/web/src/components/lan-address-banner.tsx": {
        count: 1,
        reason: "hides the move notice when this tab is already on the new address"
    },
    "apps/web/src/components/notifications/notification-favicon.tsx": {
        count: 1,
        reason: "the desktop app's icon for this server"
    },
    "apps/web/src/components/open-in-app.tsx": { count: 2, reason: DEEP_LINK },
    "apps/web/src/components/polar/session-lifecycle/session-details.tsx": {
        count: 1,
        reason: DEEP_LINK
    },
    "apps/web/src/components/public-ip-domain-banner.tsx": {
        count: 1,
        reason: "tells whether this tab is on a bare address"
    },
    "apps/web/src/components/rich-text/code-run.tsx": {
        count: 1,
        reason: "base of the sandboxed runner frame"
    },
    "apps/web/src/components/rich-text/rich-text-editor.tsx": {
        count: 1,
        reason: "recognizes links to this instance in pasted text"
    },
    "apps/web/src/lib/chat/e2ee/account-key-client.ts": { count: 1, reason: PASSKEY },
    "apps/web/src/lib/drive/still-store.ts": { count: 1, reason: SAME_TAB },
    "apps/web/src/lib/hard-navigation-guard.ts": {
        count: 1,
        reason: "matches this page's own router requests during a call"
    },
    "apps/web/src/lib/local-address.ts": { count: 8, reason: LAN },
    "apps/web/src/lib/open-link.ts": {
        count: 1,
        reason: "tells a link to this instance from an outside one"
    },
    "apps/web/src/lib/polar/embed-bridge.ts": { count: 1, reason: MESSAGE },
    "apps/web/src/lib/session-risk/client.ts": { count: 2, reason: MESSAGE },
    "apps/web/src/lib/vault/passkey-client.ts": { count: 2, reason: PASSKEY },
    "packages/core/src/integrity-guard.ts": { count: 1, reason: SAME_TAB },
    "packages/core/src/passkeys.ts": { count: 1, reason: PASSKEY },
    "packages/diagrams/src/editor/constants.ts": { count: 1, reason: VENDORED },
    "packages/diagrams/src/editor/data/url.ts": { count: 2, reason: VENDORED },
    "packages/diagrams/src/editor/element/elementLink.ts": { count: 1, reason: VENDORED },
    "packages/diagrams/src/editor/fonts/DiagramFontFace.ts": { count: 1, reason: VENDORED },
    "packages/ui/src/automation/blocks.tsx": { count: 1, reason: "same-origin check on an anchor" },
    "packages/ui/src/downloads/account/cli-section.tsx": { count: 1, reason: FALLBACK },
    "packages/ui/src/downloads/account/deck-install-steps.tsx": { count: 1, reason: FALLBACK },
    "packages/ui/src/downloads/account/extension-steps.tsx": {
        count: 1,
        reason: "illustration of the host, not a link"
    },
    "packages/ui/src/downloads/account/mobile-methods.tsx": { count: 1, reason: FALLBACK },
    "packages/ui/src/downloads/account/terminal-card.tsx": { count: 1, reason: FALLBACK },
    "apps/virtual-machines/src/screens/machine-panel.tsx": { count: 1, reason: WEBSOCKET }
};

function* sources(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
        if (name === "node_modules") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) yield* sources(path);
        else if (/\.(?:ts|tsx|js|mjs)$/.test(name)) yield path;
    }
}

function reads(): Map<string, number> {
    const found = new Map<string, number>();
    for (const root of ROOTS) {
        for (const file of sources(root)) {
            const count = readFileSync(file, "utf8").match(READ)?.length ?? 0;
            if (count) found.set(relative(DASHBOARD, file).split("\\").join("/"), count);
        }
    }
    return found;
}

describe("links built on the page's own address", () => {
    const found = reads();

    it("only read the page's origin where nothing leaves this tab", () => {
        const unexpected = [...found]
            .filter(([path, count]) => ALLOWED[path]?.count !== count)
            .map(
                ([path, count]) => `${path}: ${count} read(s), allowed ${ALLOWED[path]?.count ?? 0}`
            );
        expect(
            unexpected,
            "a shared link uses useAppUrl(); a same-tab read goes in ALLOWED with its reason"
        ).toEqual([]);
    });

    it("keeps no allow-list entry for a file that no longer reads it", () => {
        expect(Object.keys(ALLOWED).filter((path) => !found.has(path))).toEqual([]);
    });
});
