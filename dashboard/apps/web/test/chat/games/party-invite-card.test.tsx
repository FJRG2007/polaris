// @vitest-environment jsdom

/** The invite card while the match is open, and once it has ended. */

import { withMessages } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { PartyInviteCardView } from "@/lib/chat/party-invite-card";

let reading: PartyInviteCardView = { state: "ended" };

vi.mock("@/app/(app)/chat/party-invite-actions", () => ({
    readPartyInviteCardAction: async () => reading
}));

const { PartyInviteCard } = await import("@/app/(app)/chat/party-invite-card");

afterEach(cleanup);

describe("PartyInviteCard", () => {
    it("names the game, the host and the code, with Join", async () => {
        reading = { state: "open", code: "NP715X", path: "/play/NP715X", game: "Sea battle", host: "Ana" };
        render(withMessages(<PartyInviteCard code="NP715X" />, "en-US"));
        expect(await screen.findByText("Sea battle")).toBeTruthy();
        expect(screen.getByText("Hosted by Ana")).toBeTruthy();
        expect(screen.getByText("NP715X")).toBeTruthy();
        expect(screen.getByRole("link", { name: "Join" }).getAttribute("href")).toBe(
            "/play/NP715X"
        );
    });

    it("says the match has ended, with no way in, in the reader's language", async () => {
        reading = { state: "ended" };
        render(withMessages(<PartyInviteCard code="NP715X" />, "es-ES"));
        expect(await screen.findByText("Esta partida ha terminado.")).toBeTruthy();
        expect(screen.queryByRole("link")).toBeNull();
    });
});
