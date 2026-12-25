// @vitest-environment jsdom

/**
 * While the call screen is still loading, whoever the call has read is drawn:
 * a caller on a slow load sees the person who answered.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeetingView } from "@/lib/chat/meetings";
import { CallRoomFallback } from "@/app/(app)/chat/call-room-fallback";

vi.mock("@/components/avatar", () => ({ Avatar: () => null }));
vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));

const seat = (id: string, userId: string, name: string) => ({
    id,
    userId,
    name,
    admission: "admitted"
});
const meeting = {
    id: "call-1",
    participants: [seat("s-me", "me", "Me"), seat("s-vic", "vic", "Vic")]
} as unknown as MeetingView;

afterEach(cleanup);

const draw = (departed: string[]) =>
    render(
        <CallRoomFallback
            call={{ meeting, departed: new Set(departed) }}
            meetingId="call-1"
            channelId="dm"
            viewerId="me"
        />
    );

describe("the call before its screen has loaded", () => {
    it("draws the reader once and whoever the call's roster lists", () => {
        draw([]);
        expect(screen.queryByText("Vic")).not.toBeNull();
        expect(screen.queryByText("Me")).toBeNull();
        expect(screen.queryByText("callRoom.you")).not.toBeNull();
    });

    it("leaves out somebody who has gone", () => {
        draw(["s-vic"]);
        expect(screen.queryByText("Vic")).toBeNull();
    });
});
