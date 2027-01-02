/**
 * The shooter's locker and drop: every item of the catalog can be drawn and named, only catalog items can be saved,
 * the others are told ids and nothing else, and the glider opens when it should.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { readEvent } from "../../../arcade/engine/shooter/net/protocol.js";
import { OUTFITS } from "../../../arcade/engine/shooter/cosmetics/outfits.js";
import { SharedWorld } from "../../../arcade/engine/shooter/net/shared-world.js";
import { buildGlider } from "../../../arcade/engine/shooter/cosmetics/gliders.js";
import { PERSON_BONES } from "../../../arcade/engine/shooter/characters/pedestrians.js";
import { DROP, createDiver, stepDiver } from "../../../arcade/engine/shooter/modes/royale.js";
import {
    DEFAULT_LOOK,
    GLIDER_IDS,
    OUTFIT_IDS,
    readLook
} from "../../../arcade/src/lib/cosmetics/catalog";
import english from "../../../arcade/messages/en-US/new-york.json";
import spanish from "../../../arcade/messages/es-ES/new-york.json";
import { lookSchema } from "../../../arcade/src/lib/cosmetics/schema";
import { loadLook, saveLook } from "../../../arcade/src/lib/cosmetics/settings";

const rows = new Map<string, string>();
vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findUnique: async ({ where }: { where: { key: string } }) =>
                rows.has(where.key) ? { value: rows.get(where.key) } : null,
            upsert: async ({ create }: { create: { key: string; value: string } }) => {
                rows.set(create.key, create.value);
            }
        }
    }
}));

describe("the catalog", () => {
    it("offers enough of each, the default first", () => {
        expect(OUTFIT_IDS.length).toBeGreaterThanOrEqual(6);
        expect(GLIDER_IDS.length).toBeGreaterThanOrEqual(5);
        expect(DEFAULT_LOOK).toEqual({ outfit: OUTFIT_IDS[0], glider: GLIDER_IDS[0] });
    });

    it("can draw and name every item", () => {
        expect(Object.keys(OUTFITS).sort()).toEqual([...OUTFIT_IDS].sort());
        for (const outfit of Object.values(OUTFITS) as { pieces: [keyof typeof PERSON_BONES][] }[]) {
            for (const [bone] of outfit.pieces) expect(PERSON_BONES[bone]).toBeTypeOf("number");
        }
        for (const id of GLIDER_IDS) {
            const glider = buildGlider(id);
            expect(glider.hands).toHaveLength(2);
            expect(glider.hands[0][0]).toBeGreaterThan(glider.hands[1][0]);
        }
        for (const words of [english, spanish]) {
            expect(Object.keys(words.locker.outfits).sort()).toEqual([...OUTFIT_IDS].sort());
            expect(Object.keys(words.locker.gliders).sort()).toEqual([...GLIDER_IDS].sort());
        }
    });
});

describe("saving what somebody wears", () => {
    beforeEach(() => rows.clear());

    it("takes only a full look of catalog items", () => {
        expect(lookSchema.safeParse({ outfit: "aviator", glider: "kite" }).success).toBe(true);
        for (const bad of [
            null,
            {},
            { outfit: "aviator" },
            { outfit: "gold", glider: "kite" },
            { outfit: "aviator", glider: "kite", extra: 1 }
        ]) {
            expect(lookSchema.safeParse(bad).success).toBe(false);
        }
    });

    it("gives back what was saved to that account, and the default otherwise", async () => {
        expect(await loadLook("one")).toEqual(DEFAULT_LOOK);
        await saveLook("one", { outfit: "racer", glider: "wing" });
        expect(await loadLook("one")).toEqual({ outfit: "racer", glider: "wing" });
        expect(await loadLook("two")).toEqual(DEFAULT_LOOK);
    });

    it("reads anything unknown as the default", () => {
        expect(readLook({ outfit: "gold", glider: 7 })).toEqual(DEFAULT_LOOK);
        expect(readLook("nonsense")).toEqual(DEFAULT_LOOK);
    });
});

describe("what the others are told", () => {
    const world = () => {
        const sent: unknown[] = [];
        const shooter = { time: 10, match: null };
        const director = { dropping: true, royale: { diver: { phase: "glide" } } };
        const shared = new SharedWorld({
            shooter,
            director,
            controller: {},
            self: () => ({ id: "me" }),
            lead: () => false,
            send: (event: unknown) => sent.push(event),
            look: () => ({ outfit: "frost", glider: "balloon" })
        });
        return { shared, sent, shooter, director };
    };

    it("is ids and the part of the drop, again only on a change or now and then", () => {
        const { shared, sent, shooter, director } = world();
        shared.tellLook();
        shared.tellLook();
        expect(sent).toEqual([{ t: "wear", o: "frost", g: "balloon", d: "glide" }]);
        director.dropping = false;
        shared.tellLook();
        shooter.time += 6;
        shared.tellLook();
        expect(sent).toHaveLength(3);
        expect(sent[2]).toEqual({ t: "wear", o: "frost", g: "balloon", d: null });
    });

    it("is kept per player, unknown ids read as the default", () => {
        const { shared } = world();
        shared.active = true;
        shared.peers = new Map([["them", { id: "them" }]]);
        shared.onEvent("them", false, { t: "wear", o: "ranger", g: "nothing", d: "bus" });
        expect(shared.wear("them")).toEqual({ look: { outfit: "ranger", glider: DEFAULT_LOOK.glider }, drop: "bus" });
        expect(shared.riders()).toBe(1);
        expect(readEvent({ t: "wear", o: "ranger", g: "kite", d: "swim" }, false)).toBeNull();
        expect(readEvent({ t: "wear", o: 4, g: "kite" }, false)).toBeNull();
    });
});

describe("opening the glider", () => {
    const center = { x: 0, z: 0 };
    const ground = () => 0;
    const jumped = () => {
        const diver = createDiver(center);
        stepDiver(diver, 0.1, DROP.earliest, center, { jump: true }, ground);
        expect(diver.phase).toBe("fall");
        return diver;
    };

    it("falls faster head down, and opens by itself near the ground", () => {
        const flat = jumped(), diving = jumped();
        stepDiver(flat, 1, 3, center, {}, ground);
        stepDiver(diving, 1, 3, center, { dive: 1 }, ground);
        expect(diving.y).toBeCloseTo(flat.y - DROP.dive);
        while (flat.phase === "fall") stepDiver(flat, 0.1, 5, center, {}, ground);
        expect(flat.phase).toBe("glide");
        expect(flat.y).toBeLessThanOrEqual(DROP.openAt);
        expect(flat.y).toBeGreaterThan(DROP.openAt - 5);
    });

    it("opens on a second press, never closes again and lands", () => {
        const diver = jumped();
        stepDiver(diver, 0.1, 3, center, { jump: true }, ground);
        expect(diver.phase).toBe("glide");
        stepDiver(diver, 0.1, 3, center, { jump: true, dive: 1 }, ground);
        expect(diver.phase).toBe("glide");
        expect(diver.dive).toBe(0);
        for (let i = 0; i < 2000 && diver.phase !== "landed"; i++) stepDiver(diver, 0.1, 5, center, {}, ground);
        expect(diver).toMatchObject({ phase: "landed", y: 0 });
    });
});
