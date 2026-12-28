"use client";

/**
 * A call on a meeting room's TV: everybody in it, and whatever is being shared.
 *
 * This seat only watches and listens. It joins the call's room under its own
 * identity and takes part in the call's key exchange (`call-e2ee-session`), so
 * an encrypted call reaches it the way it reaches anybody in it. Its sound
 * starts off, because the phone on the table is the room's microphone and
 * speaker until somebody hands the sound to the TV.
 */

import { cn } from "@polaris/ui";
import { MicOff } from "lucide-react";
import { BLANK_POSTER } from "./tv-video";
import * as room from "@/lib/tv/show/room";
import type { Participant } from "livekit-client";
import { useEffect, useRef, useState } from "react";
import { callServerUrl } from "@/app/(app)/chat/call-address";
import type { ShowCommand, ShowReport } from "@/lib/tv/show/shows";

export interface MeetingWords {
    readonly joining: string;
    readonly alone: string;
    readonly reconnecting: string;
    readonly screenOf: string;
}

interface RoomTicket {
    readonly url: string;
    readonly token: string;
    readonly room: string;
    readonly encrypted: boolean;
}

/** Waits between rejoins once the client has given up: about a minute in all. */
export const REJOIN_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000] as const;

interface Person {
    readonly identity: string;
    readonly name: string;
    readonly muted: boolean;
    readonly speaking: boolean;
    readonly camera: MediaStreamTrack | null;
    readonly screen: MediaStreamTrack | null;
    readonly voices: readonly MediaStreamTrack[];
}

interface Player {
    report: () => ShowReport;
    run: (command: ShowCommand) => boolean;
}

export function MeetingRoom({
    ticket,
    player,
    words,
    onFail
}: {
    ticket: RoomTicket | null;
    player: React.RefObject<Player | null>;
    words: MeetingWords;
    onFail: (failed: boolean) => void;
}) {
    const [people, setPeople] = useState<readonly Person[]>([]);
    const [link, setLink] = useState<"joining" | "live" | "reconnecting">("joining");
    const [layout, setLayout] = useState<room.RoomLayout>("auto");
    const [muted, setMuted] = useState(true);

    useEffect(() => {
        player.current = {
            report: () => ({
                phase: link === "live" ? "playing" : link === "joining" ? "loading" : "buffering",
                muted,
                layout
            }),
            run: (command) => {
                if (command.command === "mute") setMuted(command.muted);
                else if (command.command === "layout") setLayout(command.layout);
                return true;
            }
        };
    });

    useEffect(() => {
        const listen = (event: KeyboardEvent): void => {
            if (event.key === "ArrowRight" || event.key === "Enter") {
                setLayout((now) => room.nextLayout(now));
            } else if (event.key === "ArrowLeft") {
                setLayout((now) => room.nextLayout(now, -1));
            }
        };
        window.addEventListener("keydown", listen);
        return () => window.removeEventListener("keydown", listen);
    }, []);

    useEffect(() => {
        if (!ticket) return onFail(true);
        let live = true;
        let leave: (() => void) | null = null;
        let wake: ReturnType<typeof setTimeout> | undefined;

        const join = async (held: RoomTicket): Promise<void> => {
            const [lk, callKeys] = await Promise.all([
                import("livekit-client"),
                import("@/app/(app)/chat/call-e2ee-session")
            ]);
            if (!live) return;
            // Never in the clear: a WebView too old to decrypt does not join.
            if (held.encrypted && !lk.isE2EESupported()) return onFail(true);
            const provider = held.encrypted ? callKeys.makeKeyProvider(lk) : null;
            const worker = provider
                ? new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), {
                      type: "module",
                      name: "Call encryption"
                  })
                : null;
            const joined = new lk.Room(
                provider && worker ? { e2ee: { keyProvider: provider, worker } } : {}
            );
            let keys: { stop(): void } | null = null;
            let released = false;
            let ready = false;
            let dropped = false;
            const release = (): void => {
                if (released) return;
                released = true;
                keys?.stop();
                void joined.disconnect();
                worker?.terminate();
            };
            leave = release;

            const person = (one: Participant): Person => {
                const track = (source: string): MediaStreamTrack | null => {
                    const publication = [...one.trackPublications.values()].find(
                        (published) => published.source === source && !published.isMuted
                    );
                    return publication?.track?.mediaStreamTrack ?? null;
                };
                return {
                    identity: one.identity,
                    name: one.name || "",
                    muted: !one.isMicrophoneEnabled,
                    speaking: one.isSpeaking,
                    camera: track(lk.Track.Source.Camera),
                    screen: track(lk.Track.Source.ScreenShare),
                    voices: [
                        track(lk.Track.Source.Microphone),
                        track(lk.Track.Source.ScreenShareAudio)
                    ].filter((found): found is MediaStreamTrack => found !== null)
                };
            };
            const read = (): void => {
                if (!live || released) return;
                setPeople(
                    [...joined.remoteParticipants.values()]
                        .filter((one) => !room.isTvIdentity(one.identity))
                        .map(person)
                );
            };
            for (const event of [
                lk.RoomEvent.ParticipantConnected,
                lk.RoomEvent.ParticipantDisconnected,
                lk.RoomEvent.ParticipantNameChanged,
                lk.RoomEvent.TrackSubscribed,
                lk.RoomEvent.TrackUnsubscribed,
                lk.RoomEvent.TrackMuted,
                lk.RoomEvent.TrackUnmuted,
                lk.RoomEvent.ActiveSpeakersChanged
            ]) {
                joined.on(event, read);
            }
            joined
                .on(lk.RoomEvent.Reconnecting, () => live && setLink("reconnecting"))
                .on(lk.RoomEvent.Reconnected, () => live && setLink("live"))
                // Only once the client has given up, or when this page leaves.
                .on(lk.RoomEvent.Disconnected, () => {
                    if (!live || released) return;
                    dropped = true;
                    if (ready) void rejoin();
                });

            await joined.connect(callServerUrl(held.url), held.token);
            if (!live) return release();
            if (provider) {
                await joined.setE2EEEnabled(true);
                // No group to bind to: a TV holds no sealed-chat keys.
                keys = await callKeys.startCallKeys({
                    room: joined,
                    lk,
                    provider,
                    roomName: held.room,
                    binding: () => Promise.resolve(null),
                    onLock: () => undefined
                });
            }
            if (dropped) throw new Error("The call server dropped the TV");
            ready = true;
            setLink("live");
            read();
        };

        // The client retries a dropped connection itself; this is for after it
        // gave up (a restarted call server), which only a new ticket gets past.
        const rejoin = async (): Promise<void> => {
            setLink("reconnecting");
            for (const wait of REJOIN_WAITS_MS) {
                leave?.();
                setPeople([]);
                await new Promise((resolve) => (wake = setTimeout(resolve, wait)));
                if (!live) return;
                try {
                    const response = await fetch("/api/tv/show/room", { method: "POST" });
                    if (!response.ok) continue;
                    const { room: next } = (await response.json()) as { room: RoomTicket };
                    await join(next);
                    return;
                } catch {
                    // Still away: the next, longer wait tries again.
                }
            }
            if (live) onFail(true);
        };

        void join(ticket).catch(() => live && onFail(true));
        return () => {
            live = false;
            clearTimeout(wake);
            leave?.();
        };
    }, [ticket, onFail]);

    const sharer = people.find((one) => one.screen !== null);
    const stage = room.stageFor(layout, sharer !== undefined);

    return (
        <>
            {people.map((one) =>
                one.voices.map((voice) => <Voice key={voice.id} track={voice} muted={muted} />)
            )}
            {link === "joining" ? (
                <p className="text-2xl">{words.joining}</p>
            ) : people.length === 0 && link === "reconnecting" ? null : people.length === 0 ? (
                <p className="px-12 text-center text-2xl">{words.alone}</p>
            ) : stage === "grid" ? (
                <div
                    className="grid size-full auto-rows-fr gap-3 p-6"
                    style={{
                        gridTemplateColumns: `repeat(${room.gridColumns(people.length)}, minmax(0, 1fr))`
                    }}
                >
                    {people.map((one) => (
                        <Tile key={one.identity} person={one} />
                    ))}
                </div>
            ) : (
                <div className="flex size-full gap-3 p-6">
                    <div className="relative min-h-0 min-w-0 flex-1">
                        <Video track={sharer!.screen!} className="object-contain" />
                        <p className="absolute start-3 top-3 max-w-[80%] truncate rounded-md bg-black/70 px-3 py-1 text-lg">
                            {words.screenOf.replace("{name}", sharer!.name)}
                        </p>
                    </div>
                    {stage === "stage" ? (
                        <div className="flex w-1/5 min-w-0 flex-col gap-3">
                            {people.slice(0, 5).map((one) => (
                                <Tile key={one.identity} person={one} />
                            ))}
                        </div>
                    ) : null}
                </div>
            )}
            {link === "reconnecting" ? (
                <p role="status" className="absolute top-4 rounded-md bg-black/80 px-4 py-2 text-xl">
                    {words.reconnecting}
                </p>
            ) : null}
        </>
    );
}

function Tile({ person }: { person: Person }) {
    return (
        <div
            className={cn(
                "relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden rounded-xl bg-white/10",
                person.speaking && "ring-4 ring-white"
            )}
        >
            {person.camera ? (
                <Video track={person.camera} className="object-cover" />
            ) : (
                <span aria-hidden className="text-5xl font-semibold">
                    {person.name.trim().charAt(0).toUpperCase()}
                </span>
            )}
            <p className="absolute bottom-2 start-2 flex max-w-[calc(100%-1rem)] items-center gap-2 rounded-md bg-black/70 px-3 py-1 text-lg">
                {person.muted ? <MicOff aria-hidden className="size-5 shrink-0" /> : null}
                <span className="truncate" title={person.name}>{person.name}</span>
            </p>
        </div>
    );
}

function useStream(element: React.RefObject<HTMLMediaElement | null>, track: MediaStreamTrack) {
    useEffect(() => {
        const media = element.current;
        if (!media) return;
        media.srcObject = new MediaStream([track]);
        void media.play().catch(() => undefined);
        return () => {
            media.srcObject = null;
        };
    }, [element, track]);
}

function Video({ track, className }: { track: MediaStreamTrack; className: string }) {
    const element = useRef<HTMLVideoElement>(null);
    useStream(element, track);
    return (
        <video
            ref={element}
            autoPlay
            playsInline
            muted
            poster={BLANK_POSTER}
            className={cn("absolute inset-0 size-full bg-black", className)}
        />
    );
}

function Voice({ track, muted }: { track: MediaStreamTrack; muted: boolean }) {
    const element = useRef<HTMLAudioElement>(null);
    useStream(element, track);
    return <audio ref={element} autoPlay muted={muted} />;
}
