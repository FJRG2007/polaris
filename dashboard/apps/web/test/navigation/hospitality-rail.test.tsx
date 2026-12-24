/**
 * BUG-0190: on a Hospitality screen, Polaris' own rail lists the app's screens,
 * and a waiter's rail leaves the manager's screens out - the same answer the
 * page gives when one is opened by address.
 */

import { POLARIS_APPS } from "@/lib/apps";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BY_MANAGE } from "@polaris-app/hospitality/src/lib/own-permission";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ prefetch: () => {} }),
    usePathname: () => "/hospitality/kitchen",
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/app/(app)/launcher-waiting-actions", () => ({ markLauncherReadAction: async () => ({}) }));
vi.mock("@/components/notifications/notifications-provider", () => ({
    useHoldConversationNotices: () => () => ({ settle: () => undefined, abandon: () => undefined })
}));

const { AppSidebar } = await import("@/components/app-sidebar");

const APPS = POLARIS_APPS.map((app) => app.id);
const EVERYONE = ["", "kitchen", "pass", "calling", "delivery", "reservations", "display", "clock", "menu"];
const MANAGER = ["till", "reports", "stock", "customers", "devices"];
const href = (path: string) => (path ? `/hospitality/${path}` : "/hospitality");

describe("Hospitality in Polaris' rail", () => {
    it("lists all fourteen screens for a manager", () => {
        // What the host's can() answers for a manager: the coarse key and every finer key it grants.
        const held = ["hospitality.manage", ...BY_MANAGE];
        const html = renderToStaticMarkup(<AppSidebar appIds={APPS} held={held} installed={["hospitality"]} />);
        for (const path of [...EVERYONE, ...MANAGER]) expect(html, path).toContain(`href="${href(path)}"`);
    });

    it("leaves the manager's screens out of a waiter's rail", () => {
        const html = renderToStaticMarkup(<AppSidebar appIds={APPS} held={[]} installed={["hospitality"]} />);
        for (const path of EVERYONE) expect(html, path).toContain(`href="${href(path)}"`);
        for (const path of MANAGER) expect(html, path).not.toContain(`href="${href(path)}"`);
    });
});
