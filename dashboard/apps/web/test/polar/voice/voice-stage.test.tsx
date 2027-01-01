// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { MessagesWrapper } from "../../setup/i18n";
import { VoiceStage } from "@/components/polar/voice-stage";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/polar/voice-orb", () => ({ VoiceOrb: () => null }));

afterEach(cleanup);

const vision = {
    source: null,
    stream: null,
    error: null,
    screenAvailable: true,
    camera: vi.fn(async () => undefined),
    screen: vi.fn(async () => undefined),
    flip: vi.fn(async () => undefined),
    stop: vi.fn()
};

function show(props: Partial<ComponentProps<typeof VoiceStage>>) {
    return render(
        <VoiceStage
            host={null}
            minimized={false}
            onMinimize={() => undefined}
            orb="listening"
            level={() => 0}
            status="Listening"
            muted={false}
            onMute={() => undefined}
            onEnd={() => undefined}
            {...props}
        />,
        { wrapper: MessagesWrapper }
    );
}

describe("the call screen", () => {
    it("says why a model cannot see, and then opens nothing", () => {
        show({
            vision: {
                state: vision,
                refusal: "ElevenLabs Agents can't see images",
                onSnapshot: () => undefined
            }
        });
        const blocked = screen.getAllByRole("button", {
            name: "ElevenLabs Agents can't see images"
        });
        expect(blocked).toHaveLength(2);
        fireEvent.click(blocked[0]!);
        expect(vision.camera).not.toHaveBeenCalled();
    });

    it("still stops what is shared once the model can no longer see it", () => {
        const sharing = { ...vision, source: { kind: "camera" } as never, stop: vi.fn() };
        show({
            vision: { state: sharing, refusal: "This model can't see", onSnapshot: () => undefined }
        });
        fireEvent.click(screen.getByRole("button", { name: "Turn camera off" }));
        expect(sharing.stop).toHaveBeenCalledOnce();
    });

    it("opens the microphone only while the talk button is held", () => {
        const onHold = vi.fn();
        show({ muted: true, hold: { onHold } });
        const talk = screen.getByRole("button", { name: "Hold to talk" });
        fireEvent.pointerDown(talk);
        fireEvent.pointerUp(talk);
        fireEvent.keyDown(talk, { key: " " });
        fireEvent.keyUp(talk, { key: " " });
        expect(onHold.mock.calls.map(([held]) => held)).toEqual([true, false, true, false]);
        expect(screen.queryByRole("button", { name: "Mute microphone" })).toBeNull();
    });
});
