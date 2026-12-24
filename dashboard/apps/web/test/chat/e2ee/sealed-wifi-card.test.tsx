// @vitest-environment jsdom

/**
 * A Wi-Fi card sent in a sealed conversation: the sender's page seals the
 * network inside the message, the server is told nothing about it, and the
 * reader's page draws the same card from what the seal opens to.
 */

import { withMessages } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const spies = vi.hoisted(() => ({
    sendSealed: vi.fn(async (_channelId: string, _bytes: PromiseLike<Uint8Array>) => "stored-1")
}));

vi.mock("@polaris/db", () => ({ prisma: {}, Prisma: {} }));
vi.mock("@/app/(app)/chat/actions", () => ({ sealedLinkCardAction: async () => ({ preview: null }) }));
vi.mock("@/lib/chat/e2ee/mls-browser", () => ({
    openBrowserDevice: async () => ({ ensureGroup: async () => undefined, sendSealed: spies.sendSealed }),
    browserDeviceId: () => "device-1"
}));
vi.mock("@/lib/chat/e2ee/account-key-client", () => ({
    deviceAccountHpke: async () => null,
    setUpAccountKey: async () => false,
    onAccountKeyKept: () => () => undefined
}));
vi.mock("@/lib/chat/e2ee/sealed-search-index", () => ({
    SealedSearchIndex: { open: async () => ({ record: async () => undefined, close: () => undefined }) }
}));

const sealedChat = await import("@/lib/chat/e2ee/sealed-chat");
const { withOpened } = await import("@/app/(app)/chat/opened-sealed");
const { WifiCard } = await import("@/app/(app)/chat/wifi-card");

const CHANNEL = "22222222-2222-4222-8222-222222222222";
const wifi = {
    ssid: "Home",
    security: "wpa2wpa3" as const,
    password: "hunter2hunter2",
    hidden: false,
    sentAt: Date.UTC(2026, 11, 20, 10, 0, 0)
};

beforeEach(() => {
    spies.sendSealed.mockClear();
    sealedChat.configureSealedChat("viewer-1");
});

afterEach(() => {
    cleanup();
    sealedChat.configureSealedChat(null);
});

async function sendCard() {
    await sealedChat.sendSealedMessage({
        channelId: CHANNEL,
        clientKey: crypto.randomUUID(),
        body: "Wi-Fi: Home",
        wifi
    });
    const [, sealed, meta] = spies.sendSealed.mock.calls[0] as unknown as [
        string,
        PromiseLike<Uint8Array>,
        Record<string, unknown>
    ];
    return { sealed: await sealed, meta };
}

describe("sending a Wi-Fi card sealed", () => {
    it("puts the network inside the seal and nothing of it beside the seal", async () => {
        const { sealed, meta } = await sendCard();
        expect(sealedChat.decodeSealedContent(sealed)?.wifi).toEqual(wifi);
        expect(JSON.stringify(meta)).not.toContain("hunter2");
        expect(JSON.stringify(meta)).not.toContain("Home");
    });

    it("refuses a card that is not a network", () => {
        const bytes = new TextEncoder().encode(
            JSON.stringify({ v: 1, body: "x", wifi: { ...wifi, password: "" } })
        );
        expect(sealedChat.decodeSealedContent(bytes)).toBeNull();
    });
});

describe("reading a sealed Wi-Fi card", () => {
    const row = { id: "m1", channelId: CHANNEL, body: "", sealed: true } as unknown as Parameters<
        typeof withOpened
    >[0][number];

    it("draws the card component from the seal", async () => {
        const { sealed } = await sendCard();
        const [drawn] = withOpened([row], () => sealedChat.decodeSealedContent(sealed));
        expect(drawn?.components).toEqual([{ type: "wifi", ...wifi }]);
    });

    it("shows the network, hides the password until asked, and says it may have changed", async () => {
        const { sealed } = await sendCard();
        const [drawn] = withOpened([row], () => sealedChat.decodeSealedContent(sealed));
        const card = drawn!.components![0] as Parameters<typeof WifiCard>[0]["card"];
        render(withMessages(<WifiCard card={card} />));
        expect(screen.getByText("Home")).toBeTruthy();
        expect(screen.getByText("WPA2/WPA3")).toBeTruthy();
        expect(screen.queryByText("hunter2hunter2")).toBeNull();
        expect(screen.getByText(/The password may have changed since/)).toBeTruthy();
        fireEvent.click(screen.getByLabelText("Show password"));
        expect(screen.getByText("hunter2hunter2")).toBeTruthy();
    });
});
