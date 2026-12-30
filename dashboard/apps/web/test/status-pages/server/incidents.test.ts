/**
 * Incidents and maintenance: impacts per component, past incidents, incidents
 * the monitors open and close, recurring windows, templates and Markdown.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
    statusPage: { findFirst: vi.fn(), findMany: vi.fn() },
    statusIncident: { create: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    statusMaintenance: { findMany: vi.fn(), updateMany: vi.fn() }
}));
vi.mock("@polaris/db", () => ({ prisma }));
const announce = vi.hoisted(() => vi.fn());
vi.mock("@polaris-app/status-pages/src/lib/notices", () => ({ announce }));

import { safeHref } from "@polaris-app/status-pages/src/screens/markdown";
import { publicStatusPage } from "@polaris-app/status-pages/src/lib/public";
import { incidentInput } from "@polaris-app/status-pages/src/model/schemas";
import { fillTemplate, nextWindow } from "@polaris-app/status-pages/src/model/incidents";
import { autoIncidents, rollRecurring } from "@polaris-app/status-pages/src/lib/automation";

const now = new Date("2026-03-10T12:00:00Z");
const PAGE_ID = "01900000-0000-7000-8000-000000000001";
const HOUR = 3_600_000;

describe("incident input", () => {
    const base = { pageId: PAGE_ID, title: "Outage", impact: "major", body: "Down" };

    it("takes a past incident, never a future or a backwards one", () => {
        const startedAt = "2020-01-01T10:00:00Z";
        expect(incidentInput.safeParse({ ...base, startedAt }).success).toBe(true);
        expect(incidentInput.safeParse({ ...base, startedAt: "2999-01-01" }).success).toBe(false);
        expect(
            incidentInput.safeParse({ ...base, startedAt, resolvedAt: "2019-01-01" }).success
        ).toBe(false);
    });
});

describe("recurring windows", () => {
    it("finds the next one still to end, keeping the day of the month", () => {
        const anchor = new Date("2026-01-31T02:00:00Z");
        expect(nextWindow(anchor, HOUR, "monthly", new Date("2026-02-01"))?.startsAt).toEqual(
            new Date("2026-02-28T02:00:00Z")
        );
        expect(nextWindow(anchor, HOUR, "monthly", new Date("2026-03-01"))?.startsAt).toEqual(
            new Date("2026-03-31T02:00:00Z")
        );
        expect(nextWindow(anchor, HOUR, "weekly", now)?.startsAt).toEqual(
            new Date("2026-03-14T02:00:00Z")
        );
    });

    it("moves an ended window on and clears what was announced", async () => {
        prisma.statusMaintenance.findMany.mockResolvedValue([
            {
                id: "w1",
                startsAt: new Date("2026-03-10T02:00:00Z"),
                endsAt: new Date("2026-03-10T03:00:00Z"),
                recurrence: "daily",
                recurrenceAnchor: new Date("2026-03-01T02:00:00Z"),
                recurrenceUntil: null
            }
        ]);
        await rollRecurring(now);
        expect(prisma.statusMaintenance.updateMany.mock.calls[0]![0].data).toEqual({
            startsAt: new Date("2026-03-11T02:00:00Z"),
            endsAt: new Date("2026-03-11T03:00:00Z"),
            startNotifiedAt: null,
            endNotifiedAt: null
        });
    });
});

describe("templates and messages", () => {
    it("fills the known variables only", () => {
        expect(fillTemplate("{components} slow {nope}", { components: "API" })).toBe(
            "API slow {nope}"
        );
    });

    it("follows web and mail links only", () => {
        expect(safeHref("https://example.com")).toBe("https://example.com");
        expect(safeHref("javascript:alert(1)")).toBeNull();
    });
});

describe("automatic incidents", () => {
    beforeEach(() => vi.clearAllMocks());

    const page = (outages: object[], incidents: object[] = [], maintenance: object[] = []) => [
        {
            id: PAGE_ID,
            autoIncidentLocale: "en-US",
            components: [
                {
                    id: "c1",
                    name: "API",
                    hidden: false,
                    statusOverride: null,
                    monitors: [{ check: { outages } }]
                }
            ],
            maintenance,
            incidents
        }
    ];
    const outage = { startedAt: new Date("2026-03-10T11:00:00Z") };

    it("opens one from when the monitor went down, and tells subscribers", async () => {
        prisma.statusPage.findMany.mockResolvedValue(page([outage]));
        await autoIncidents(now);
        expect(prisma.statusIncident.create.mock.calls[0]![0].data).toMatchObject({
            startedAt: outage.startedAt,
            impact: "major",
            componentImpacts: { c1: "down" },
            autoComponentId: "c1"
        });
        expect(announce).toHaveBeenCalledTimes(1);
    });

    it("resolves it on recovery", async () => {
        prisma.statusPage.findMany.mockResolvedValue(
            page([], [{ id: "i1", autoComponentId: "c1", resolvedAt: null }])
        );
        await autoIncidents(now);
        expect(prisma.statusIncident.update.mock.calls[0]![0].data.state).toBe("resolved");
    });

    it("does not reopen one closed by hand, nor open inside maintenance", async () => {
        prisma.statusPage.findMany.mockResolvedValue(
            page([outage], [{ id: "i1", autoComponentId: "c1", resolvedAt: now }])
        );
        await autoIncidents(now);
        const window = {
            componentIds: ["c1"],
            startsAt: new Date("2026-03-10T11:30:00Z"),
            endsAt: new Date("2026-03-10T13:00:00Z")
        };
        prisma.statusPage.findMany.mockResolvedValue(page([outage], [], [window]));
        await autoIncidents(now);
        expect(prisma.statusIncident.create).not.toHaveBeenCalled();
    });
});

describe("impacts on the public page", () => {
    it("shows the incident's impact when it is worse than the checks", async () => {
        prisma.statusPage.findFirst.mockResolvedValue({
            title: "Acme",
            description: "",
            subscribersEnabled: true,
            historyDays: 90,
            groups: [],
            components: [
                {
                    id: "c1",
                    name: "API",
                    description: "",
                    groupId: null,
                    statusOverride: null,
                    link: "",
                    tags: [],
                    monitors: [{ check: { lastStatus: "up", days: [] } }]
                }
            ],
            incidents: [
                {
                    id: "i1",
                    title: "Errors",
                    state: "identified",
                    impact: "major",
                    componentIds: ["c1"],
                    componentImpacts: { c1: "partial" },
                    postmortem: "",
                    startedAt: now,
                    resolvedAt: null,
                    updates: []
                }
            ],
            maintenance: []
        });
        const view = await publicStatusPage("acme", now);
        expect(view?.components[0]?.state).toBe("partial");
        expect(view?.incidents[0]).not.toHaveProperty("commander");
    });
});
