/**
 * When Polaris sets up its own off-machine backup, proposes one, or leaves it
 * alone. The case that must never happen is overwriting a plan somebody made.
 */

import { describe, expect, it } from "vitest";
import {
    decideProtection,
    usableNas,
    type OffsiteCandidate
} from "@/lib/backups/default-protection";

const nas = (over: Partial<OffsiteCandidate> = {}): OffsiteCandidate => ({
    connectionId: "c1",
    name: "Office NAS",
    kind: "smb",
    status: "active",
    destinationId: null,
    ...over
});

describe("usableNas", () => {
    it("drops clouds, buckets and a NAS that is not answering", () => {
        expect(
            usableNas([
                nas({ kind: "gdrive" }),
                nas({ kind: "s3" }),
                nas({ kind: "dropbox" }),
                nas({ status: "error" })
            ])
        ).toEqual([]);
    });

    it("prefers a purpose-built NAS to a generic share", () => {
        const kinds = usableNas([
            nas({ kind: "sftp" }),
            nas({ kind: "smb" }),
            nas({ kind: "unifi-unas" })
        ]).map((one) => one.kind);
        expect(kinds).toEqual(["unifi-unas", "smb", "sftp"]);
    });
});

describe("decideProtection", () => {
    it("creates the plan when nothing protects the database and a NAS is connected", () => {
        const decision = decideProtection({
            resource: null,
            planDestinationKinds: [],
            candidates: [nas()]
        });
        expect(decision).toMatchObject({ action: "create", target: { connectionId: "c1" } });
    });

    it("creates it for a database protected on demand with no plan", () => {
        expect(
            decideProtection({
                resource: { planId: null },
                planDestinationKinds: [],
                candidates: [nas()]
            }).action
        ).toBe("create");
    });

    it("does nothing when there is no NAS to use", () => {
        expect(
            decideProtection({ resource: null, planDestinationKinds: [], candidates: [] })
        ).toEqual({
            action: "none",
            reason: "no-nas"
        });
    });

    it("does nothing when a plan already copies it to another machine", () => {
        for (const kind of ["connection", "host"]) {
            expect(
                decideProtection({
                    resource: { planId: "p" },
                    planDestinationKinds: ["local", kind],
                    candidates: [nas()]
                })
            ).toEqual({ action: "none", reason: "offsite" });
        }
    });

    it("proposes, and never changes, a plan of the operator's own kept on this machine", () => {
        const decision = decideProtection({
            resource: { planId: "p" },
            planDestinationKinds: ["local"],
            candidates: [nas()]
        });
        expect(decision.action).toBe("propose");
    });

    it("does not bring back a plan of its own the operator removed", () => {
        expect(
            decideProtection({
                resource: { planId: null },
                planDestinationKinds: [],
                candidates: [nas()],
                createdBefore: true
            })
        ).toEqual({ action: "none", reason: "removed" });
    });

    it("proposes instead of editing a plan that already has its name", () => {
        expect(
            decideProtection({
                resource: null,
                planDestinationKinds: [],
                candidates: [nas()],
                namedPlanExists: true
            }).action
        ).toBe("propose");
    });
});
