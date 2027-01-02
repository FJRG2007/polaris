/**
 * Opening a message, and how long it takes.
 *
 * Polaris keeps envelopes and fetches a body the first time somebody opens it -
 * which is the right storage model (a mailbox is forty megabytes of slide decks
 * nobody will read) and the wrong reading experience, because that first open is
 * a round trip to somebody else's IMAP server: a connection, a mailbox lock, the
 * body structure, then the parts. Next to a webmail that holds everything itself,
 * it felt slow, and it was.
 *
 * The fix is not a different storage model. It is that nobody clicks a row they
 * have not been looking at: the pointer rests, or the keyboard cursor lands, and
 * that is enough time to have gone and got it.
 *
 * Asserted against the source, because what matters is the shape - once per
 * message, on a rest rather than on every crossing, and never replacing a handler
 * the row was already given. Running it would prove a mock was called.
 */

import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const MAIL = new URL("../../src/app/(app)/mail/", import.meta.url);

const list = await readFile(new URL("mail-view.tsx", MAIL), "utf8");
const store = await readFile(new URL("message-store.ts", MAIL), "utf8");

describe("fetching a body before it is asked for", () => {
    it("asks for exactly what pressing the row asks for", () => {
        // The same request, so the press finds the answer already here rather
        // than starting a second one - see `opening-is-not-queued`.
        expect(store).toContain("export function warmMessage(messageId: string): Promise<void>");
        const warm = store.slice(store.indexOf("export function warmMessage"));
        expect(warm).toContain("readMessage(messageId)");
    });

    it("never surfaces a failure from something nobody asked for", () => {
        const warm = store.slice(store.indexOf("export function warmMessage"));
        const body = warm.slice(0, warm.indexOf("\n}"));
        // Both ways out answer with nothing: whatever is wrong with it will be
        // wrong again, visibly, if the message is actually opened.
        expect(body).toContain("() => undefined,");
    });

    it("waits for the pointer to rest", () => {
        // Running down a list of fifty must ask for nothing.
        expect(list).toMatch(/const WARM_AFTER_MS = \d+;/);
        expect(list).toContain("setTimeout(() => {");
    });

    it("asks once per message and never again", () => {
        // The answer is kept on the row, so a second ask is a database read for
        // nothing.
        expect(list).toContain("warmed.current.has(messageId)");
        expect(list).toContain("warmed.current.add(next)");
    });

    it("runs one at a time, however fast the pointer moves", () => {
        // A body that is not held yet is a whole IMAP session, and the large
        // mail hosts answer a dozen at once by locking the account out of its
        // own mailbox. So a rest that lands while one is in the air waits in a
        // single slot rather than opening a second connection.
        expect(list).toContain("if (fetching.current) return;");
        expect(list).toContain("while (onScreen.current && wanted.current)");
        expect(list).toContain("await warmMessage(next);");
    });

    it("is reached by the pointer and by the keyboard", () => {
        // Somebody arrowing down a list is deciding what to open exactly as
        // somebody hovering is, and the wait afterwards is the same wait.
        expect(list).toContain("onPointerEnter={(event) => {");
        expect(list).toContain("if (onRow?.leadMessageId) warm(onRow.leadMessageId, onRow.id);");
    });

    it("adds to the handlers the row was given rather than replacing them", () => {
        // The row is a context-menu trigger and is handed handlers by it.
        // Overwriting one would cost the right-click menu to save a fetch.
        expect(list).toContain("rest.onPointerEnter?.(event);");
        expect(list).toContain("rest.onFocus?.(event);");
    });

    it("stops when the screen goes", () => {
        // A timer that fires after this list is gone, or a slot drained after
        // it, asks for a body nobody is waiting for.
        expect(list).toContain("if (warming.current) clearTimeout(warming.current);");
        expect(list).toContain("onScreen.current = false;");
    });
});

describe("marking it read", () => {
    it("writes the row before it tells the mail server", async () => {
        // It went the way a move does - connection, mailbox lock, STORE, and
        // only then the row - so opening a message cost a full round trip to
        // somebody else's server before the list stopped being bold. And when
        // that failed it failed in silence, which is "I open it and it does not
        // go read" reported as a mystery.
        const messages = await readFile(
            new URL("../../src/lib/mailbox/messages.ts", import.meta.url),
            "utf8"
        );
        expect(messages).toContain("const flag = FLAG_ACTIONS[action];");
        expect(messages).toContain("return await setFlag(userId, whole, flag);");
        const set = messages.slice(messages.indexOf("async function setFlag("));
        const body = set.slice(0, set.indexOf("/** What one folder"));
        // The row and the conversation's counts first...
        expect(body.indexOf("prisma.mailMessage.updateMany")).toBeLessThan(
            body.indexOf("withImap")
        );
        expect(body).toContain("await refreshThreadsFor(accountIds)");
        // ...and the server after the answer has gone, on the same `afterResponse` the
        // folder catch-up already uses.
        expect(body).toContain("afterResponse(pushThenRelease)");
        // And held until that push has finished, so a sync in between keeps the
        // flag rather than the server's old one (see `sync-keeps-held-flags`).
        expect(body.indexOf("holdFlag(")).toBeLessThan(
            body.indexOf("prisma.mailMessage.updateMany")
        );
    });

    it("leaves a move alone, which must not be believed before the server agrees", async () => {
        // Deleting a row for a message the server still holds is a message that
        // comes back on the next sync having been gone from the screen.
        const messages = await readFile(
            new URL("../../src/lib/mailbox/messages.ts", import.meta.url),
            "utf8"
        );
        const move = messages.slice(messages.indexOf("const role = MOVE_ACTIONS[action];"));
        expect(move).toContain("await client.messageMove(uids, target.path, { uid: true })");
        // The server first, the row after - the opposite order to a flag.
        expect(move.indexOf("messageMove")).toBeLessThan(move.indexOf("deleteMany"));
    });
});

describe("a press, rather than a pointer passing", () => {
    it("asks for the body with no wait at all", async () => {
        // The wait exists so running down a list of fifty asks for nothing. A
        // press is somebody having decided, a moment before the navigation - and
        // most people click a row without hovering it first.
        expect(list).toContain("const warmNow = useCallback(");
        expect(list).toContain("onPointerDown={(event) => {");
        expect(list).toContain("onDecided();");
    });
});
