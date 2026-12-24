/**
 * A reply's quote of a sealed message: the server cannot read the quoted words,
 * so it sends the quote empty and marked `sealed`, and the reader's page fills
 * it from the quoted message as it opened it. Before this the quote line read
 * "attachment" under every reply in a sealed conversation.
 */

import { describe, expect, it, vi } from "vitest";
import type { ChatMessageView } from "@/lib/chat/messages";

vi.setConfig({ testTimeout: 15000 });

vi.mock("@/lib/chat/e2ee/mls-browser", () => ({ openBrowserDevice: async () => ({}), browserDeviceId: () => "device-1" }));
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({ deviceAccountHpke: async () => null, setUpAccountKey: async () => false, onAccountKeyKept: () => () => undefined }));
vi.mock("@/lib/chat/e2ee/sealed-search-index", () => ({ SealedSearchIndex: { open: async () => ({ record: async () => undefined, close: () => undefined }) } }));

const { unopened, withOpened } = await import("@/app/(app)/chat/opened-sealed");

const quote = { id: "quoted-1", channelId: "channel-1", authorName: "Grace", excerpt: "", deleted: false, forwarded: false, sealed: true as const };

function row(overrides: Partial<ChatMessageView>): ChatMessageView {
    return { id: "reply-1", channelId: "channel-1", body: "my answer", sealed: false, quote: null, attachments: [], poll: null, ...overrides } as unknown as ChatMessageView;
}

describe("a reply quoting a sealed message", () => {
    it("shows the quoted words once the quoted message opened here", () => {
        const quoted = row({ id: "quoted-1", sealed: true, body: "" });
        const reply = row({ quote });
        const opened = (id: string) => (id === "quoted-1" ? { body: "the **thing** she said" } : undefined);
        const shown = withOpened([quoted, reply], opened);
        expect(shown[1]?.quote?.excerpt).toBe("the thing she said");
    });

    it("reads the quoted message's own version when it is in the list", () => {
        const quoted = row({ id: "quoted-1", sealed: true, body: "", sealedEditedAt: "2026-11-30T10:00:00.000Z" });
        const reply = row({ quote });
        const opened = (id: string, editedAt?: string) => (id === "quoted-1" && editedAt ? { body: "edited words" } : id === "quoted-1" ? { body: "first words" } : undefined);
        expect(withOpened([quoted, reply], opened)[1]?.quote?.excerpt).toBe("edited words");
    });

    it("is left as it came until the quoted message opens", () => {
        const reply = row({ quote });
        expect(withOpened([reply], () => undefined)[0]?.quote?.excerpt).toBe("");
    });

    it("asks to open a quoted message the page does not hold", () => {
        const reply = row({ quote });
        expect(unopened([reply], () => undefined).get("channel-1")).toEqual(["quoted-1"]);
    });

    it("leaves a quote of a plain message alone", () => {
        const reply = row({ quote: { ...quote, sealed: undefined, excerpt: "plain words" } as never });
        expect(withOpened([reply], () => ({ body: "something else" }))[0]?.quote?.excerpt).toBe("plain words");
        expect(unopened([reply], () => undefined).size).toBe(0);
    });
});
