/**
 * Polaris apps > Mail > Settings: the switch for Dymo API's spam check.
 *
 * What has to hold: it cannot be turned on without Dymo API set up, and says
 * where that is fixed; a stop says why in words; and what it has spent today
 * and this month is on the screen - in both languages.
 */

import { withMessages } from "../setup/i18n";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { DymoSpamOverview } from "@/lib/mailbox/dymo-spam";

vi.mock("@/app/(app)/admin/apps/[appId]/settings/_mail/actions", () => ({
    setDymoSpamAction: async () => ({}),
    retryDymoSpamAction: async () => ({})
}));

// The brand marks are drawn from files the test renderer does not load; what is
// pinned is that the card asks for Dymo's.
vi.mock("@/components/logos", () => ({
    IntegrationLogo: ({ slug }: { slug: string }) => <i data-logo={slug} />
}));

const { DymoSpamView } = await import("@/app/(app)/admin/apps/[appId]/settings/_mail/dymo-spam-view");
const { builtInHasSettings } = await import("@/lib/apps/app-settings");

const ready: DymoSpamOverview = {
    enabled: true,
    configured: true,
    cap: 1000,
    today: 12,
    thisMonth: 345,
    stopped: null
};

describe("the Dymo API spam check switch", () => {
    it("is on Mail's settings page", () => {
        expect(builtInHasSettings("mail")).toBe(true);
    });

    it("names what it costs and shows what it spent", () => {
        const html = renderToStaticMarkup(withMessages(<DymoSpamView initial={ready} />));
        expect(html).toContain("Spam check with Dymo API");
        expect(html).toContain("paid plan");
        expect(html).toContain("one request per new sender");
        expect(html).toContain("12 of 1,000");
        expect(html).toContain("345");
        expect(html).not.toContain("mailApp.");
    });

    it("cannot be turned on without Dymo API set up, and says where to fix it", () => {
        const html = renderToStaticMarkup(
            withMessages(<DymoSpamView initial={{ ...ready, enabled: false, configured: false }} />)
        );
        expect(html).toMatch(/role="switch"[^>]*disabled|disabled[^>]*role="switch"/);
        expect(html).toContain("Dymo API is not set up");
        expect(html).toContain('href="/admin/integrations"');
    });

    it("says why it stopped, with a way to try again", () => {
        const html = renderToStaticMarkup(
            withMessages(
                <DymoSpamView initial={{ ...ready, stopped: { cause: "plan", until: Date.now() + 3_600_000 } }} />
            )
        );
        expect(html).toContain("Dymo API refused: the spam check needs the paid plan.");
        expect(html).toContain("Try again now");
    });

    it("says when today's requests are used up", () => {
        const html = renderToStaticMarkup(withMessages(<DymoSpamView initial={{ ...ready, today: 1000 }} />));
        expect(html).toContain("1,000 requests are used. Checking resumes at midnight UTC.");
    });

    it("reads in Spanish", () => {
        const html = renderToStaticMarkup(
            withMessages(
                <DymoSpamView initial={{ ...ready, stopped: { cause: "key", until: Date.now() + 1000 } }} />,
                "es-ES"
            )
        );
        expect(html).toContain("Detección de spam con Dymo API");
        expect(html).toContain("Dymo API rechazó la clave.");
        expect(html).not.toContain("mailApp.");
    });
});

describe("the card's brand", () => {
    it("carries Dymo API's logo beside its name", () => {
        const html = renderToStaticMarkup(withMessages(<DymoSpamView initial={ready} />));
        expect(html).toContain('data-logo="dymo"');
    });
});
