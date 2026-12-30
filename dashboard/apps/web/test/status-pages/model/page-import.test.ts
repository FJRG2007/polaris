import { describe, expect, it } from "vitest";
import { parsePageImport } from "@polaris-app/status-pages/src/model/page-import";

describe("another status page's JSON", () => {
    it("reads Statuspage's summary", () => {
        const found = parsePageImport(
            JSON.stringify({
                page: { name: "Acme" },
                components: [
                    { id: "g", name: "Core", group: true },
                    { id: "a", name: "API", group: false, group_id: "g" }
                ],
                incidents: [
                    {
                        name: "Errors",
                        impact: "major",
                        status: "resolved",
                        created_at: "2026-01-01T10:00:00Z",
                        resolved_at: "2026-01-01T11:00:00Z",
                        components: [{ name: "API" }],
                        incident_updates: [
                            { status: "resolved", body: "Fixed", created_at: "2026-01-01T11:00:00Z" },
                            { status: "investigating", body: "Looking", created_at: "2026-01-01T10:00:00Z" }
                        ]
                    }
                ]
            })
        )!;
        expect(found.source).toBe("statuspage");
        expect(found.components).toEqual([{ name: "API", description: "", group: "Core" }]);
        expect(found.incidents[0]).toMatchObject({ impact: "major", state: "resolved" });
        expect(found.incidents[0]!.updates.map((u) => u.state)).toEqual(["investigating", "resolved"]);
    });

    it("reads openstatus's feed", () => {
        const found = parsePageImport(
            JSON.stringify({
                pageComponents: [{ id: 1, name: "Web", order: 1, groupId: 2 }],
                pageComponentGroups: [{ id: 2, name: "Edge" }],
                statusReports: [
                    {
                        title: "Slow",
                        status: "monitoring",
                        pageComponents: [1],
                        statusReportUpdates: [
                            { status: "monitoring", message: "Better", date: "2026-01-02T00:00:00Z" }
                        ]
                    }
                ]
            })
        )!;
        expect(found.components[0]).toMatchObject({ name: "Web", group: "Edge" });
        expect(found.incidents[0]).toMatchObject({
            state: "monitoring",
            resolvedAt: null,
            components: ["Web"]
        });
    });

    it("reads Cachet's collections, gathered", () => {
        const found = parsePageImport(
            JSON.stringify({
                components: { data: [{ id: 1, name: "DB", group_id: 3 }] },
                groups: { data: [{ id: 3, name: "Data" }] },
                incidents: {
                    data: [
                        { name: "Down", message: "Out", status: 4, created_at: "2026-01-03 00:00:00", component_id: 1 }
                    ]
                }
            })
        )!;
        expect(found.components[0]).toMatchObject({ name: "DB", group: "Data" });
        expect(found.incidents[0]).toMatchObject({ state: "resolved", components: ["DB"] });
    });

    it("refuses what it cannot read", () => {
        expect(parsePageImport("nope")).toBeNull();
        expect(parsePageImport("{}")).toBeNull();
    });
});
