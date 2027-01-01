/** A drawing match held by the server: what each stream is sent. */

import { afterEach, describe, expect, it } from "vitest";
import * as store from "../../../../arcade/src/lib/party/match-store";
import { wordText } from "../../../../arcade/src/lib/party/draw/words";

afterEach(() => store.resetMatches());

function watch(code: string, token: string) {
    const events: store.PartyEvent[] = [];
    store.watchMatch(code, token, (event) => events.push(event), () => {});
    return events;
}

const texts = (events: store.PartyEvent[]) =>
    events.flatMap((event) =>
        event.type === "chat" && "text" in event.message ? [event.message.text] : []
    );

describe("a drawing match on the server", () => {
    it("streams ink as changes and keeps the word out of the chat", () => {
        const opened = store.openMatch({
            kind: "draw",
            ownerId: "u1",
            quiz: null,
            guests: false,
            playAs: "Ana",
            rooms: {} as store.MatchRooms,
            record: async () => {}
        })!;
        const join = (name: string) => {
            const joined = store.joinByCode(opened.code, name);
            if (typeof joined === "string") throw new Error(joined);
            return joined.token;
        };
        const [ben, cai] = [join("Ben"), join("Cai")];
        const ana = watch(opened.code, opened.token);
        const benSees = watch(opened.code, ben);
        const caiSees = watch(opened.code, cai);
        // Its lines pass through the server, never the dashboard's conversation
        expect(ana).toContainEqual({ type: "room", guests: true, channelId: null });
        expect(store.actInMatch(opened.code, opened.token, { type: "start" })).toBe("ok");
        expect(store.actInMatch(opened.code, opened.token, { type: "pick", choice: 0 })).toBe("ok");

        const change = { do: "fill", color: 1, x: 1, y: 1 } as const;
        const ink = { type: "ink", turn: 1, change } as const;
        expect(store.actInMatch(opened.code, ben, ink)).toBe("refused");
        expect(store.actInMatch(opened.code, opened.token, ink)).toBe("ok");
        expect(benSees.at(-1)).toEqual({ type: "ink", turn: 1, change });
        // A stream opened late is sent the whole drawing
        const late = watch(opened.code, cai);
        expect(late).toContainEqual({ type: "canvas", turn: 1, ops: [change] });

        const view = [...ana].reverse().find((event) => event.type === "view");
        const first = late.find((event) => event.type === "view");
        expect(view?.type === "view" && view.view.draw!.ops).toEqual([]);
        expect(first?.type === "view" && first.view.draw!.word).toBeNull();

        // The drawer's view names the word once it has been broadcast
        const owner = watch(opened.code, opened.token).find((event) => event.type === "view");
        const ref = owner?.type === "view" ? owner.view.draw!.word! : "";
        const word = wordText(ref, "en");
        store.actInMatch(opened.code, ben, { type: "chat", text: "no idea" });
        store.actInMatch(opened.code, ben, { type: "chat", text: word });
        store.actInMatch(opened.code, ben, { type: "chat", text: "that was easy" });
        expect(texts(caiSees)).toEqual(["no idea"]);
        expect(texts(ana)).toEqual(["no idea", word, "that was easy"]);
        const history = watch(opened.code, cai).find((event) => event.type === "history");
        expect(history?.type === "history" && history.messages).toHaveLength(1);
    });

    it("has no seat for the computer", () => {
        const opened = store.openMatch({
            kind: "draw",
            ownerId: "u1",
            quiz: null,
            guests: false,
            playAs: "Ana",
            record: async () => {}
        })!;
        const action = { type: "computer", level: "easy", name: "PC" } as const;
        expect(store.actInMatch(opened.code, opened.token, action)).toBe("refused");
    });
});
