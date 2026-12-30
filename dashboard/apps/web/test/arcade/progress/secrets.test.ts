/** A hidden achievement's words never reach a browser before it is unlocked. */

import { join } from "node:path";
import { fakeDb } from "./fake-db";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as any }));

vi.mock("@polaris/db", () => ({
    prisma: new Proxy({}, { get: (_, key: string) => state.db[key] })
}));
vi.mock("@polaris/app-host", () => ({ host: {} }));

import enUS from "../../../../arcade/src/lib/progress/hidden-words/en-US.json";
import esES from "../../../../arcade/src/lib/progress/hidden-words/es-ES.json";
import { arcadeCatalogs, gameMessages } from "../../../../arcade/messages";
import { ACHIEVEMENTS } from "../../../../arcade/src/lib/progress/achievements";
import { progressOf, unlockedSince } from "../../../../arcade/src/lib/progress/read";

const arcade = join(__dirname, "../../../../arcade");
const hidden = [...new Set(ACHIEVEMENTS.filter((each) => each.hidden).map((each) => each.words))];
const words = (secrets: Record<string, { title: string; body: string }>) =>
    Object.values(secrets).flatMap((each) => [each.title, each.body]);

/** Every file a browser may be sent: the screens and their catalogs. */
function shipped(): string {
    const files = (dir: string) =>
        readdirSync(join(arcade, dir), { recursive: true, encoding: "utf8" })
            .filter((name) => /\.(tsx?|json)$/.test(name))
            .map((name) => join(arcade, dir, name));
    return [
        join(arcade, "messages/index.ts"),
        ...files("messages/en-US"),
        ...files("messages/es-ES"),
        ...files("src/screens")
    ]
        .map((file) => readFileSync(file, "utf8"))
        .join("\n");
}

beforeEach(() => void (state.db = fakeDb()));

describe("hidden achievements", () => {
    it("have their words in every language, apart from the shipped ones", () => {
        expect(Object.keys(enUS).sort()).toEqual([...hidden].sort());
        expect(Object.keys(esES).sort()).toEqual([...hidden].sort());
        const sent = shipped();
        for (const text of [...words(enUS), ...words(esES)])
            expect(sent).not.toContain(JSON.stringify(text));
        for (const locale of ["en-US", "es-ES"]) {
            const t = arcadeCatalogs.translator(locale, "arcade");
            expect(gameMessages(locale, "arcade")).toBeTruthy();
            expect(t("progress.secret")).not.toContain("{");
        }
        expect(sent).not.toMatch(/progress\/hidden-words|progress\/words/);
    });

    it("are left out of an answer while locked, and given in the reader's language after", async () => {
        const locked = JSON.stringify(await progressOf("ana", "chess", "es-ES"));
        for (const text of [...words(enUS), ...words(esES)])
            expect(locked).not.toContain(JSON.stringify(text));
        await state.db.arcadeAchievement.createMany({
            data: [{ userId: "ana", achievementId: "chess.scholar" }]
        });
        const { achievements } = await progressOf("ana", "chess", "es-ES");
        expect(achievements).toContainEqual(
            expect.objectContaining({ id: "chess.scholar", text: esES.scholar })
        );
        const after = JSON.stringify(achievements);
        expect(after).not.toContain(esES.castleMate.title);
        expect(await unlockedSince("ana", new Date(0), "en-US")).toEqual([
            { words: "scholar", title: enUS.scholar.title }
        ]);
    });
});
