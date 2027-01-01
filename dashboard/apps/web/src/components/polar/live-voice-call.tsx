"use client";

/**
 * Live voice in a Polar chat: the person talks with a speech-to-speech model
 * over a direct connection (`live-link.ts`), as in ChatGPT's voice mode - it
 * answers as soon as you stop, stops the moment you talk over it, and what both
 * of you said shows as it is said.
 *
 * Each exchange is saved into the chat the call started on, as a question and
 * its reply (`/api/polar/voice/live/turn`). A request that needs Polar's tools
 * goes through `ask_polar`: it is sent as the next message of that chat, so it
 * runs with every tool, approval and rule a typed one has, and the voice reads
 * the answer back. Changing the model or the voice, and a dropped network,
 * open a new connection with what was said so far.
 *
 * Before the browser asks for the microphone the page says why; a refusal
 * stays on screen with a way to try again.
 */

import Link from "next/link";
import { Button } from "@polaris/ui";
import { AudioLines, Mic } from "lucide-react";
import type { ChatStatus, UIMessage } from "ai";
import { openLiveLink } from "@/lib/polar/live-link";
import type { CallVision } from "@/lib/polar/call-vision";
import type { ComputerSight } from "@/lib/polar/computer-sight";
import { readySentences } from "@/lib/polar/voice-call";
import type { OrbState } from "@/components/polar/voice-orb";
import { VoiceStage } from "@/components/polar/voice-stage";
import { CallApprovals, waitingParts } from "@/components/polar/polar-voice";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { VoiceSettingsButton, type VoicePrefs } from "@/components/polar/voice-settings";
import {
    HISTORY_LINE_MAX,
    HISTORY_MOST,
    pickVoiceModel,
    voiceFor,
    type HistoryLine
} from "@/lib/polar/voice-models";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
    CallUsage,
    RealtimeCall,
    RealtimeLink,
    RealtimeSnapshot
} from "@/lib/polar/realtime-link";
import {
    ASK_POLAR_ANSWER_MAX,
    ASK_POLAR_TOOL,
    askPolarArgsSchema,
    EMPTY_LEDGER,
    ledgerStep,
    liveParentId,
    type LiveEvent
} from "@/lib/polar/live-voice";

export interface LiveVoiceCallProps {
    threadId: string;
    /** A new chat is temporary: one the call starts stays that way. */
    temporary: boolean;
    /** The project a new chat goes into. */
    projectId: string | null;
    /** The provider of the model the chat is on: the call runs on it when it can. */
    provider: string | null;
    messages: UIMessage[];
    status: ChatStatus;
    /** Send a request as the next message of the thread. */
    onSend: (text: string) => void;
    /** An exchange saved: shown in the thread without waiting for a reload. */
    onSaved: (messages: UIMessage[]) => void;
    /** Go on by transcription instead. */
    onTranscribed: () => void;
    onEnd: () => void;
    prefs: VoicePrefs;
    vision: CallVision;
    /** Attach a picture of what is shared to the message being written. */
    onSnapshot: () => void;
    /** The computer this call sees and uses, in the floating Polar. */
    computer?: { sight: ComputerSight; steps: number };
    /** Where the full call screen goes. */
    host?: HTMLElement | null;
    minimized?: boolean;
    onMinimize?: (minimized: boolean) => void;
    tools?: Record<string, { title: string; destructive: boolean }>;
    onApprove?: (id: string, approved: boolean) => void;
}

type Permission = "checking" | "ask" | "granted";

/** How the microphone stands before anything is opened. "prompt" (and a
 *  browser that cannot say) means the page explains before the browser asks. */
async function microphonePermission(): Promise<"granted" | "prompt" | "denied"> {
    try {
        const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
        return status.state;
    } catch {
        return "prompt";
    }
}

function textOf(message: UIMessage): string {
    return message.parts
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n\n")
        .trim();
}

/** What a finished reply in the thread says out loud, for the voice to read. */
export function spokenAnswer(message: UIMessage | undefined): string | null {
    if (!message || message.role !== "assistant") return null;
    const said = readySentences(textOf(message), 0, true).sentences.join(" ").trim();
    return said ? said.slice(0, ASK_POLAR_ANSWER_MAX) : null;
}

/** The newest lines of a chat, for a call that opens or reopens on it. Pure. */
export function historyOf(messages: readonly UIMessage[]): HistoryLine[] {
    return messages
        .flatMap((message): HistoryLine[] => {
            const text = textOf(message).slice(0, HISTORY_LINE_MAX).trim();
            return text && (message.role === "user" || message.role === "assistant")
                ? [{ role: message.role, text }]
                : [];
        })
        .slice(-HISTORY_MOST);
}

const newId = () => crypto.randomUUID();

/** Longest wait for Polar's answer to an `ask_polar` request. */
const ASK_TIMEOUT_MS = 180_000;
/** How long to wait before each try to reconnect a call that dropped. */
export const RECONNECT_AFTER_MS = [1_000, 3_000, 8_000];
/** The model's own audio level at which the orb shows it speaking. */
const SPEAKING_AT = 0.06;

export function LiveVoiceCall(props: LiveVoiceCallProps) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const latest = useRef(props);
    latest.current = props;
    const { prefs, vision } = props;
    // The chat's provider as the call started: reading another chat while the
    // call goes on must not move it to another provider.
    const [provider] = useState(props.provider);
    const model = pickVoiceModel(prefs.providers, prefs.settings.model, provider);
    const voice = model ? voiceFor(model, prefs.settings) : "";
    const speed = model?.speeds.length ? prefs.settings.speed : 1;
    const { language, handsFree } = prefs.settings;
    const picks = useRef({ model, voice, speed, language, handsFree });
    picks.current = { model, voice, speed, language, handsFree };

    /** The chat the call is about: moving to another one does not move it. */
    const bound = useRef(props.threadId);
    const home = useRef({
        temporary: props.temporary,
        projectId: props.projectId,
        messages: props.messages
    });
    const away = props.threadId !== bound.current;
    if (!away)
        home.current = {
            temporary: props.temporary,
            projectId: props.projectId,
            messages: props.messages
        };

    const [permission, setPermission] = useState<Permission>("checking");
    const [link, setLink] = useState<RealtimeLink | null>(null);
    const current = useRef<RealtimeLink | null>(null);
    const [notSaved, setNotSaved] = useState(false);
    const [reconnecting, setReconnecting] = useState(false);
    const tries = useRef(0);
    const usage = useRef<{ model: string; totals: CallUsage } | null>(null);
    const ledger = useRef(EMPTY_LEDGER);
    /** The `ask_polar` call waiting on the thread's reply. */
    const asked = useRef<{ from: number; sent: boolean; resolve: (output: string) => void } | null>(
        null
    );

    /** Exchanges heard while a delegated turn is under way, saved after it. */
    const held = useRef<Array<{ user: string; assistant: string }>>([]);
    /** The reply this call saved last, and the saves still on their way. */
    const lastSaved = useRef<string | null>(null);
    const saving = useRef<Promise<void>>(Promise.resolve());
    const busyTurn = () =>
        asked.current !== null ||
        latest.current.status === "submitted" ||
        latest.current.status === "streaming";
    const save = useCallback((user: string, assistant: string) => {
        if (busyTurn()) {
            held.current.push({ user, assistant });
            return;
        }
        const here = latest.current.threadId === bound.current;
        const { temporary, projectId, messages } = home.current;
        const question: UIMessage = {
            id: newId(),
            role: "user",
            parts: [{ type: "text", text: user }]
        };
        const reply: UIMessage = {
            id: newId(),
            role: "assistant",
            parts: [{ type: "text", text: assistant }]
        };
        // Away from the chat its screen says nothing newer than what was saved.
        const parentId = here
            ? liveParentId(messages, lastSaved.current)
            : (lastSaved.current ?? messages.at(-1)?.id ?? null);
        lastSaved.current = reply.id;
        if (here) latest.current.onSaved([question, reply]);
        const body = JSON.stringify({
            threadId: bound.current,
            temporary,
            projectId,
            parentId,
            user: { id: question.id, text: user },
            assistant: { id: reply.id, text: assistant }
        });
        // One at a time: an exchange is stored after the one it hangs from,
        // and a chat the call started is made once.
        saving.current = saving.current.then(() =>
            fetch("/api/polar/voice/live/turn", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body
            })
                .then((response) => {
                    if (!response.ok) setNotSaved(true);
                })
                .catch(() => setNotSaved(true))
        );
    }, []);

    const onLive = useCallback(
        (event: LiveEvent) => {
            const step = ledgerStep(ledger.current, event);
            ledger.current = step.ledger;
            // Something said while a task runs on the computer goes to it at
            // once, rather than waiting for the model's next turn.
            const waiting = asked.current;
            if (event.type === "heard" && latest.current.computer && waiting?.sent && latest.current.threadId === bound.current) {
                waiting.sent = false;
                waiting.from = latest.current.messages.length;
                latest.current.onSend(event.text);
            }
            if (step.exchange) save(step.exchange.user, step.exchange.assistant);
        },
        [save]
    );

    const runTool = useCallback(
        async (call: RealtimeCall, signal: AbortSignal): Promise<string> => {
            if (call.name !== ASK_POLAR_TOOL)
                return JSON.stringify({ error: "There is no tool by that name." });
            let args: unknown;
            try {
                args = JSON.parse(call.arguments || "{}");
            } catch {
                args = null;
            }
            const parsed = askPolarArgsSchema.safeParse(args);
            if (!parsed.success)
                return JSON.stringify({ error: "The request was empty. Nothing was asked." });
            if (latest.current.threadId !== bound.current) {
                return JSON.stringify({
                    error: "The person is looking at another chat, so nothing was done. Ask them to go back to this call's chat."
                });
            }
            return new Promise<string>((resolve) => {
                const done = (output: string) => {
                    clearTimeout(timer);
                    if (asked.current?.resolve === done) asked.current = null;
                    resolve(output);
                };
                // A turn that never starts (no model picked) or never ends is let go.
                const timer = setTimeout(
                    () => done(JSON.stringify({ error: "Polar did not answer in time." })),
                    ASK_TIMEOUT_MS
                );
                asked.current = {
                    from: latest.current.messages.length,
                    sent: false,
                    resolve: done
                };
                signal.addEventListener(
                    "abort",
                    () => done(JSON.stringify({ error: "The call ended." })),
                    { once: true }
                );
                latest.current.onSend(parsed.data.request);
            });
        },
        []
    );

    // The thread's reply to an `ask_polar` request, once it has finished.
    useEffect(() => {
        const waiting = asked.current;
        if (!waiting || away) return;
        if (props.status === "submitted" || props.status === "streaming") {
            waiting.sent = true;
            return;
        }
        if (!waiting.sent) return;
        const last = props.messages.at(-1);
        const approval = props.messages.length > waiting.from ? waitingParts(last)[0] : undefined;
        if (approval) {
            waiting.resolve(
                JSON.stringify({
                    waiting: `Polar needs the person to approve "${approval.name}" on screen.`
                })
            );
            return;
        }
        const answer = props.messages.length > waiting.from ? spokenAnswer(last) : null;
        waiting.resolve(
            answer
                ? JSON.stringify({ answer })
                : JSON.stringify({ error: "Polar could not answer. Do not claim it did." })
        );
    }, [props.status, props.messages, away]);

    // Exchanges held back during a turn are saved once it has ended, after it.
    useEffect(() => {
        if (busyTurn() || held.current.length === 0) return;
        const queued = held.current.splice(0);
        for (const exchange of queued) save(exchange.user, exchange.assistant);
    });

    /** Records what the connection now closing used. */
    const report = useCallback(() => {
        const spent = usage.current;
        usage.current = null;
        if (!spent) return;
        void fetch("/api/polar/voice/usage", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ threadId: bound.current, model: spent.model, ...spent.totals }),
            keepalive: true
        })?.catch?.(() => undefined);
    }, []);

    const open = useCallback(() => {
        setPermission("granted");
        setReconnecting(false);
        const muted = current.current?.snapshot().muted ?? false;
        current.current?.close();
        report();
        ledger.current = EMPTY_LEDGER;
        const threadId = bound.current;
        const {
            model: on,
            voice: as,
            speed: at,
            language: tongue,
            handsFree: free
        } = picks.current;
        const next = openLiveLink({
            threadId,
            lang: tongue || locale,
            picks: {
                ...(on
                    ? {
                          model: on.id,
                          ...(as ? { voice: as } : {}),
                          speed: at,
                          language: tongue as never
                      }
                    : {}),
                history: historyOf(home.current.messages)
            },
            channel: {
                mint: {
                    url: "/api/polar/voice/live",
                    body: { threadId, lang: tongue || locale, provider, ...(latest.current.computer ? { computer: true } : {}) }
                },
                runTool,
                onLive,
                onUsage: (totals) => {
                    if (on)
                        usage.current = {
                            model: on.id,
                            totals: { ...totals, seconds: Math.round(totals.seconds) }
                        };
                }
            }
        });
        // Push to talk opens with the microphone off, and somebody who muted
        // stays muted on the connection that takes over.
        if (!free || muted) next.setMuted(true);
        current.current = next;
        setLink(next);
    }, [locale, provider, runTool, onLive, report]);

    const retry = useCallback(() => {
        tries.current = 0;
        open();
    }, [open]);

    useEffect(() => {
        if (!prefs.loaded) return;
        let cancelled = false;
        void microphonePermission().then((state) => {
            if (cancelled) return;
            if (state === "granted") open();
            else setPermission("ask");
        });
        return () => {
            cancelled = true;
        };
    }, [open, prefs.loaded]);

    // A change of model, voice, speed or language needs a new connection; it
    // takes what was said with it.
    const shape = `${model?.id ?? ""}|${voice}|${speed}|${language}`;
    const opened = useRef<string | null>(null);
    useEffect(() => {
        if (!link) return;
        if (opened.current !== null && opened.current !== shape) open();
        opened.current = shape;
    }, [shape, link, open]);

    useEffect(() => {
        current.current?.setMuted(!handsFree);
    }, [handsFree]);

    // The link ends with the call.
    useEffect(
        () => () => {
            current.current?.close();
            report();
        },
        [report]
    );

    // A call that was live and dropped comes back by itself, a few times.
    const wasLive = useRef(false);
    useEffect(() => {
        if (!link) return;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const watch = () => {
            const { phase, error } = link.snapshot();
            if (phase === "live") {
                wasLive.current = true;
                tries.current = 0;
                return;
            }
            if (phase !== "failed" || error !== "failed" || !wasLive.current || timer) return;
            const wait = RECONNECT_AFTER_MS[tries.current];
            if (wait === undefined) return setReconnecting(false);
            tries.current += 1;
            setReconnecting(true);
            timer = setTimeout(open, wait);
        };
        const online = () => {
            if (wasLive.current && link.snapshot().phase === "failed") retry();
        };
        const stop = link.subscribe(watch);
        window.addEventListener("online", online);
        watch();
        return () => {
            stop();
            window.removeEventListener("online", online);
            if (timer) clearTimeout(timer);
        };
    }, [link, open, retry]);

    const sees = !!model && model.sight !== "none";
    const computer = props.computer;
    const sight = computer?.sight;
    useEffect(() => {
        link?.see?.(sees ? (sight?.source ?? vision.source) : null);
    }, [link, sees, sight, vision.source]);

    // One picture, or the screen in words, as the call opens and after each step.
    const steps = computer?.steps ?? 0;
    useEffect(() => {
        if (!link || !sight) return;
        let cancelled = false;
        const look = () => {
            if (cancelled || link.snapshot().phase !== "live") return;
            if (!sees)
                void sight.describe().then((text) => {
                    if (text && !cancelled) link.tell?.(text);
                });
            else if (link.show) link.show();
            else sight.source.renew();
        };
        if (link.snapshot().phase === "live") {
            look();
            return () => {
                cancelled = true;
            };
        }
        const stop = link.subscribe(() => {
            if (link.snapshot().phase !== "live") return;
            stop();
            look();
        });
        return () => {
            cancelled = true;
            stop();
        };
    }, [link, sight, sees, steps]);
    // Nothing stays shared with a model that cannot look at it.
    const blind = !!model && !sees;
    const { source: shared, stop: stopSharing } = vision;
    useEffect(() => {
        if (blind && shared) stopSharing();
    }, [blind, shared, stopSharing]);

    const onMinimize = props.onMinimize;
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("[role=dialog],[role=alertdialog],[role=menu],[role=listbox]"))
                return;
            if (onMinimize) onMinimize(true);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onMinimize]);

    const stage = {
        host: props.host ?? null,
        minimized: props.minimized ?? false,
        onMinimize: (next: boolean) => props.onMinimize?.(next),
        model: model?.label ?? null,
        onEnd: props.onEnd
    };
    if (!link || permission !== "granted") {
        return (
            <VoiceStage
                {...stage}
                orb="muted"
                level={() => 0}
                status={permission === "ask" ? t("voice.live.askMic") : t("voice.live.connecting")}
                muted
                onMute={open}
            >
                {permission === "ask" ? (
                    <Button type="button" variant="primary" onClick={open}>
                        <Mic />
                        {t("voice.live.allowMic")}
                    </Button>
                ) : null}
            </VoiceStage>
        );
    }
    return (
        <LiveCallView
            link={link}
            stage={stage}
            notSaved={notSaved}
            reconnecting={reconnecting}
            away={away}
            onRetry={retry}
            onTranscribed={props.onTranscribed}
            prefs={prefs}
            model={model}
            vision={{
                state: vision,
                refusal: sees ? null : t(computer ? "computer.bar.readsText" : "voice.stage.cannotSee", { model: model?.label ?? "" }),
                onSnapshot: props.onSnapshot
            }}
            tools={props.tools ?? {}}
            last={away ? undefined : props.messages.at(-1)}
            onApprove={props.onApprove}
        />
    );
}

/** The orb a live call shows for its state. */
export function liveOrb(state: RealtimeSnapshot, speaking = false): OrbState {
    if (state.muted && !speaking) return "muted";
    if (state.phase === "failed") return "error";
    if (state.phase === "connecting" || state.busy) return "thinking";
    return speaking ? "speaking" : "listening";
}

/** What went wrong with a call, and the way out of it. */
function callError(state: RealtimeSnapshot) {
    switch (state.error) {
        case null:
            return null;
        case "no_key":
            return { text: "voice.live.noKey", connect: true };
        case "key_refused":
            return { text: "voice.live.keyRefused", connect: true };
        case "no_credit":
            return { text: "voice.live.noCredit", connect: true };
        case "rule_blocked":
            return { text: "voice.live.ruleBlocked", connect: false };
        case "spend_limit":
            return { text: "voice.live.spendLimit", connect: false };
        case "mic_denied":
            return { text: "voice.micDenied", connect: false };
        case "rate_limited":
            return { text: "voice.errors.rate_limited", connect: false };
        case "time_limit":
            return { text: "voice.live.timeLimit", connect: false };
        default:
            return { text: "voice.live.failed", connect: false };
    }
}

function LiveCallView({
    link,
    stage,
    notSaved,
    reconnecting,
    away,
    onRetry,
    onTranscribed,
    prefs,
    model,
    vision,
    tools,
    last,
    onApprove
}: {
    link: RealtimeLink;
    stage: Pick<
        React.ComponentProps<typeof VoiceStage>,
        "host" | "minimized" | "onMinimize" | "model" | "onEnd"
    >;
    notSaved: boolean;
    reconnecting: boolean;
    away: boolean;
    onRetry: () => void;
    onTranscribed: () => void;
    prefs: VoicePrefs;
    model: ReturnType<typeof pickVoiceModel>;
    vision: NonNullable<React.ComponentProps<typeof VoiceStage>["vision"]>;
    tools: Record<string, { title: string; destructive: boolean }>;
    last: UIMessage | undefined;
    onApprove?: (id: string, approved: boolean) => void;
}) {
    const t = useTranslations("polar");
    const state = useSyncExternalStore(link.subscribe, link.snapshot, link.snapshot);
    const [speaking, setSpeaking] = useState(false);
    useEffect(() => {
        const timer = setInterval(
            () => setSpeaking((link.outputLevel?.() ?? 0) > SPEAKING_AT),
            150
        );
        return () => clearInterval(timer);
    }, [link]);

    const running = last?.parts.find(
        (part) =>
            "state" in part &&
            (part.state === "input-streaming" || part.state === "input-available")
    );
    const tool = running ? running.type.replace(/^tool-/, "") : null;
    const status = reconnecting
        ? t("voice.stage.reconnecting")
        : state.phase === "connecting"
          ? t("voice.live.connecting")
          : state.phase === "failed"
            ? null
            : state.busy
              ? tool
                  ? t("voice.stage.using", { tool: tools[tool]?.title ?? tool })
                  : t("voice.live.working")
              : speaking
                ? t("voice.phase.speaking")
                : state.muted
                  ? prefs.settings.handsFree
                      ? t("voice.muted")
                      : t("voice.stage.holdHint")
                  : t("voice.live.listening");
    const error = reconnecting ? null : callError(state);
    const failed = state.phase === "failed" && !reconnecting;
    const waiting = onApprove ? waitingParts(last) : [];

    return (
        <VoiceStage
            {...stage}
            orb={liveOrb(state, speaking)}
            level={link.level}
            status={status}
            detail={away ? t("voice.stage.away") : t("voice.live.description")}
            error={
                error
                    ? {
                          text: t(error.text as never),
                          action: (
                              <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
                                  {error.connect ? (
                                      <Button asChild variant="secondary" size="sm">
                                          <Link href="/polar/settings/providers">
                                              {t("voice.transcribed.connect")}
                                          </Link>
                                      </Button>
                                  ) : null}
                                  <Button
                                      type="button"
                                      variant="primary"
                                      size="sm"
                                      onClick={onRetry}
                                  >
                                      {t("voice.live.retry")}
                                  </Button>
                              </div>
                          )
                      }
                    : null
            }
            captions={{
                on: prefs.settings.captions,
                onToggle: () => prefs.change({ captions: !prefs.settings.captions }),
                heard: state.heard,
                said: state.caption
            }}
            muted={state.muted}
            onMute={() => link.setMuted(!state.muted)}
            hold={
                prefs.settings.handsFree || failed ? null : { onHold: (on) => link.setMuted(!on) }
            }
            vision={model ? vision : null}
            settings={<VoiceSettingsButton prefs={prefs} model={model} />}
            controls={
                <Button
                    type="button"
                    variant="secondary"
                    size="icon"
                    className="size-10 shrink-0 rounded-full"
                    aria-label={t("voice.live.useTranscribed")}
                    title={t("voice.live.useTranscribed")}
                    onClick={onTranscribed}
                >
                    <AudioLines />
                </Button>
            }
        >
            {notSaved ? (
                <p className="max-w-full break-words text-center text-xs text-danger-ink">
                    {t("voice.live.notSaved")}
                </p>
            ) : null}
            {waiting.length > 0 ? (
                <CallApprovals
                    waiting={waiting}
                    tools={tools}
                    onDecide={(id, approved) => onApprove?.(id, approved)}
                />
            ) : null}
        </VoiceStage>
    );
}
