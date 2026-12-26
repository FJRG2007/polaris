/**
 * Installed apps plug into core's shared surfaces from their own manifest
 * (`polaris.integrations`), never from a list in core (BUG-0229): a notice's
 * "Open ..." button, Polar's screen context, pasted-link chips, search's records
 * command and the launcher's clock commands. An app that is not installed leaves
 * no trace on any of them, and one core never heard of gets all of them.
 */

import { afterEach, describe, expect, it } from "vitest";
import { screenFor, screenRecordFor } from "@/lib/polar/screen";
import { scopeOffered, searchScope } from "@/lib/search/scopes";
import { noticeOpenLabel } from "@/lib/notifications/notice-target";
import { detectCommand, commandSuggestions } from "@/lib/search/parse";
import { referenceFromUrl, referenceHref } from "@/components/rich-text/references";
import {
    appPackages,
    packageIntegrationViews,
    registerPackageIntegrations
} from "../helpers/app-integrations";
import {
    appIntegrations,
    callControlRoute,
    supportInviteRoute,
    integrationsView,
    launcherParsersOf,
    recordSearchApps,
    registerAppIntegrations
} from "@/lib/apps/app-integrations";

const EVENT = "0193a0b2-7c1d-7e2f-8a3b-4c5d6e7f8091";
const open = (key: string) => `core:${key.replace("notice.open.", "")}`;

afterEach(() => registerAppIntegrations([]));

describe("every app package's integrations", () => {
    it("parse, and every route in them is one of the app's own", () => {
        for (const app of appPackages()) {
            if (app.integrations === undefined) continue;
            const view = packageIntegrationViews().find((one) => one.app === app.id);
            expect(view, app.id).toBeDefined();
            const declared = app.integrations as Record<string, unknown[] | undefined>;
            // Nothing declared was dropped as not the app's own.
            for (const field of [
                "opens",
                "screenKinds",
                "references",
                "launcherParsers"
            ] as const) {
                expect(view![field].length, `${app.id} ${field}`).toBe(
                    declared[field]?.length ?? 0
                );
            }
        }
    });
});

describe("with no app installed", () => {
    it("core's surfaces carry nothing of any app", () => {
        expect(appIntegrations()).toEqual([]);
        expect(noticeOpenLabel("/calendar/e/1", open)).toBe("core:page");
        expect(screenRecordFor("/calendar/booking/b1")).toBeNull();
        expect(referenceFromUrl(`/calendar/e/${EVENT}`, null)).toBeNull();
        expect(referenceHref("event", EVENT)).toBeNull();
        expect(scopeOffered(searchScope("records"), ["crm", "tasks"])).toBe(false);
        expect(detectCommand("/crm acme")).toBeNull();
        expect(launcherParsersOf("clock")).toEqual([]);
        expect(callControlRoute()).toBeNull();
        expect(supportInviteRoute()).toBeNull();
    });
});

describe("with the apps installed", () => {
    it("names what a notice opens from the app's own words, in the reader's language", () => {
        registerPackageIntegrations("en-US");
        expect(noticeOpenLabel("/calendar/e/abc", open)).toBe("Open event");
        expect(noticeOpenLabel("/cal/vote/t1", open)).toBe("Open event");
        expect(noticeOpenLabel("/calendar/time?tab=alarms", open)).toBe("Open calendar");
        expect(noticeOpenLabel("/places/devices/accounts", open)).toBe("Open devices");
        expect(noticeOpenLabel("/places/events", open)).toBe("Open Places");
        expect(noticeOpenLabel("/hospitality/reports", open)).toBe("Open register");
        // A delivered app's own address used to get a bare "Open page".
        expect(noticeOpenLabel("/x/hospitality/till", open)).toBe("Open register");
        registerPackageIntegrations("es-ES");
        expect(noticeOpenLabel("/calendar/e/abc", open)).toBe("Ver evento");
        expect(noticeOpenLabel("/hospitality", open)).toBe("Ver caja");
    });

    it("never lets an app relabel a core screen", () => {
        registerPackageIntegrations("en-US");
        expect(noticeOpenLabel("/tasks/t/1", open)).toBe("core:task");
        expect(noticeOpenLabel("/places/ups/u1", open)).toBe("core:ups");
        expect(noticeOpenLabel("/somewhere/new", open)).toBe("core:page");
    });

    it("tells Polar what the id in an app's screen is", () => {
        registerPackageIntegrations();
        expect(screenFor("/calendar/booking/b1").record).toEqual({
            kind: "booking page",
            id: "b1"
        });
        expect(screenFor("/places/panels/p1").record).toEqual({ kind: "places panel", id: "p1" });
        expect(screenFor("/wall/w1").record).toEqual({ kind: "wall panel", id: "w1" });
        expect(screenRecordFor("/apps/servers/cloud/new")?.kind).toBeNull();
        // Core's own screens are unchanged.
        expect(screenFor("/apps/servers/s1").record).toEqual({ kind: "server", id: "s1" });
    });

    it("turns a pasted link to an app's page into a chip, and the chip back into its page", () => {
        registerPackageIntegrations();
        expect(referenceFromUrl(`/calendar/e/${EVENT}`, null)).toEqual({
            kind: "event",
            id: EVENT
        });
        expect(
            referenceFromUrl(
                `https://polaris.example/calendar/e/${EVENT.toUpperCase()}?x=1`,
                "https://polaris.example"
            )
        ).toEqual({
            kind: "event",
            id: EVENT
        });
        expect(referenceHref("event", EVENT)).toBe(`/calendar/e/${EVENT}`);
        expect(referenceFromUrl("/calendar/e/not-a-uuid", null)).toBeNull();
    });

    it("offers records to whoever can open an app that answers them, with its words", () => {
        registerPackageIntegrations("en-US", new Set(["crm"]));
        expect(recordSearchApps()).toEqual(["crm"]);
        expect(scopeOffered(searchScope("records"), ["tasks"])).toBe(false);
        expect(scopeOffered(searchScope("records"), ["tasks", "crm"])).toBe(true);
        expect(detectCommand("/crm acme")).toMatchObject({
            scope: { id: "records" },
            term: "acme"
        });
        expect(detectCommand("/crm")).toMatchObject({ scope: { id: "records" }, term: "" });
        expect(commandSuggestions("/cr").map((scope) => scope.id)).toContain("records");
    });

    it("answers clock commands through the app that declares the parser", () => {
        registerPackageIntegrations();
        const [clock] = launcherParsersOf("clock");
        expect(clock).toMatchObject({ app: "calendar", post: "/api/calendar/time/quick" });
        expect(clock!.opens.timer).toBe("/calendar/time?tab=timers");
    });

    it("asks for control of a call's shared screen through the app that declares it", () => {
        registerPackageIntegrations();
        expect(callControlRoute()).toBe("/api/apps/remote-desktops/call-control");
        expect(supportInviteRoute()).toBe("/api/apps/remote-desktops/support/guest");
    });
});

describe("an app's declaration", () => {
    const prefixes = new Set(["/bakery"]);

    it("keeps only routes under the paths its bundle serves", () => {
        const view = integrationsView(
            "bakery",
            {
                opens: [
                    { route: "/bakery/o/[id]", label: { "en-US": "Open order" } },
                    { route: "/tasks", label: { "en-US": "Open tasks" } },
                    { route: "/x/bakery", label: { "en-US": "Open bakery" } }
                ],
                screenKinds: [
                    { route: "/bakery/o/[id]", kind: "bakery order", id: "id" },
                    { route: "/bakery/q/[id]", kind: "bakery queue", id: "other" },
                    { route: "/account/[id]", kind: "account", id: "id" }
                ],
                references: [{ kind: "event", route: "/chat/c/[id]" }],
                launcherParsers: [
                    {
                        parser: "clock",
                        post: "/api/tasks/x",
                        opens: { alarm: "/bakery", timer: "/bakery", stopwatch: "/bakery" }
                    }
                ]
            },
            prefixes,
            "en-US"
        );
        expect(view?.opens.map((entry) => entry.route)).toEqual(["/bakery/o/[id]", "/x/bakery"]);
        expect(view?.screenKinds.map((entry) => entry.route)).toEqual(["/bakery/o/[id]"]);
        expect(view?.references).toEqual([]);
        expect(view?.launcherParsers).toEqual([]);
    });

    it("keeps a call control route only when it is one of its own", () => {
        const own = new Set(["/bakery", "/api/bakery/control"]);
        expect(
            integrationsView(
                "bakery",
                { callControl: { route: "/api/bakery/control" } },
                own,
                "en-US"
            )?.callControl
        ).toBe("/api/bakery/control");
        expect(
            integrationsView(
                "bakery",
                { callControl: { route: "/api/chat/control" } },
                own,
                "en-US"
            )?.callControl
        ).toBeUndefined();
        expect(integrationsView("bakery", {}, own, "en-US")?.callControl).toBeUndefined();
        const invites = (route: string) =>
            integrationsView("bakery", { supportInvite: { route } }, own, "en-US")?.supportInvite;
        expect(invites("/api/bakery/control")).toBe("/api/bakery/control");
        expect(invites("/api/chat/control")).toBeUndefined();
    });

    it("is refused whole when malformed, and adds record words only to an app that searches records", () => {
        expect(
            integrationsView(
                "bakery",
                { opens: [{ route: "no-slash", label: { "en-US": "x" } }] },
                prefixes,
                "en-US"
            )
        ).toBeNull();
        expect(
            integrationsView("bakery", { recordWords: ["bake"] }, prefixes, "en-US")?.recordWords
        ).toEqual([]);
        expect(
            integrationsView("bakery", { recordWords: ["bake"] }, prefixes, "en-US", true)
                ?.recordWords
        ).toEqual(["bake"]);
    });
});
