"use client";

/**
 * The voice call of a Polar chat while one is open: it holds what outlives the
 * two kinds of call (the settings, what is being shared, whether the screen is
 * shrunk) and draws the one the person is on - speech to speech where a key of
 * theirs can, else listen, answer, speak.
 */

import { useState, type ComponentProps } from "react";
import { VoiceCall } from "@/components/polar/polar-voice";
import { useVoicePrefs } from "@/components/polar/voice-settings";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { fileOfFrame, useCallVision } from "@/lib/polar/call-vision";
import { LiveVoiceCall, type LiveVoiceCallProps } from "@/components/polar/live-voice-call";

type Transcribed = Omit<ComponentProps<typeof VoiceCall>, "screen" | "onSend" | "mode" | "onEnd">;

export type PolarCallProps = Omit<
    LiveVoiceCallProps,
    | "prefs"
    | "vision"
    | "onSnapshot"
    | "host"
    | "minimized"
    | "onMinimize"
    | "onSend"
    | "onTranscribed"
> & {
    /** Whether live voice is on offer, and whether this call chose not to use it. */
    live: boolean;
    transcribed: boolean;
    onTranscribed: (on: boolean) => void;
    host: HTMLElement | null;
    /** Whether the model answering the chat reads images. */
    chatSees: boolean;
    /** Send what was said, with the picture on screen when it was said. */
    onSend: (text: string, frame?: string | null) => void;
    /** A picture the person asked to keep: attached to their next message. */
    onAttach: (file: File) => void;
    speech: Transcribed["speech"];
    payer: Transcribed["payer"];
    transcriber: Transcribed["transcriber"];
    transcribers: Transcribed["transcribers"];
    onTranscriber: Transcribed["onTranscriber"];
    onStop: () => void;
    tools: Record<string, { title: string; destructive: boolean }>;
    onApprove: (id: string, approved: boolean) => void;
};

export function PolarCall(props: PolarCallProps) {
    const t = useTranslations("polar");
    const prefs = useVoicePrefs();
    const vision = useCallVision();
    const [minimized, setMinimized] = useState(false);
    const snapshot = () => {
        const picture = vision.source?.frame();
        if (!picture) return;
        props.onAttach(fileOfFrame(picture, vision.source!.kind));
        // The message box is under the call: shrunk so it can be written in.
        setMinimized(true);
    };

    if (props.live && !props.transcribed) {
        return (
            <LiveVoiceCall
                {...props}
                prefs={prefs}
                vision={vision}
                onSnapshot={snapshot}
                host={props.host}
                minimized={minimized}
                onMinimize={setMinimized}
                onSend={(text) => props.onSend(text)}
                onTranscribed={() => props.onTranscribed(true)}
            />
        );
    }
    return (
        <VoiceCall
            mode={{ live: props.live, onLive: () => props.onTranscribed(false) }}
            messages={props.messages}
            status={props.status}
            speech={props.speech}
            payer={props.payer}
            transcriber={props.transcriber}
            transcribers={props.transcribers}
            onTranscriber={props.onTranscriber}
            tools={props.tools}
            onSend={(text) =>
                props.onSend(text, props.chatSees ? (vision.source?.frame() ?? null) : null)
            }
            onStop={props.onStop}
            onApprove={props.onApprove}
            onEnd={props.onEnd}
            screen={{
                host: props.host,
                minimized,
                onMinimize: setMinimized,
                prefs,
                vision,
                sightRefusal: props.chatSees ? null : t("voice.stage.chatCannotSee"),
                onSnapshot: snapshot
            }}
        />
    );
}
