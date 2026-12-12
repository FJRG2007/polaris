"use client";

/**
 * Messages between the floor and the stations, drawn the same on the kitchen
 * screen, the pass and the service screen. What was sent here and nobody has
 * taken yet stands in a strip above the work, each with "Got it"; a new one
 * chimes. "Message" opens a short form: where it goes, a few ready-made
 * phrases, or a line of its own. What this place sent shows whether it was
 * seen and by whom, so nobody walks to the kitchen to ask.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH } from "./touch";
import { chime, MESSAGE_NOTES } from "./chime";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { MessageSquare, Check } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StationMessage } from "../lib/kitchen-messages";
import { ackMessageAction, readMessagesAction, sendMessageAction } from "../actions/kitchen";
import { useHospitalityLive } from "./live-client";
import {
    MESSAGE_MAX,
    MESSAGE_PLACES,
    normalizeMessage,
    type MessagePlace
} from "../model/kitchen-schemas";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    cn,
    useToast
} from "@polaris/ui";

/** Ready-made phrases per place it is sent from: what a floor or a kitchen says most. */
type Preset =
    "fire" | "hurry" | "allergy" | "cancel" | "pickup" | "outOf" | "waitAMoment" | "needHands";

const PRESETS: Readonly<Record<MessagePlace, readonly Preset[]>> = {
    floor: ["fire", "hurry", "allergy", "cancel"],
    kitchen: ["pickup", "outOf", "waitAMoment", "needHands"],
    bar: ["pickup", "outOf", "waitAMoment", "needHands"]
};

/** Whether a message is for this place: the kitchen screen on "all stations" takes the kitchen's and the bar's. */
export function isFor(message: StationMessage, at: MessagePlace | null): boolean {
    return at ? message.to === at : message.to !== "floor";
}

/**
 * The floor's messages for a screen whose own read does not carry them (the
 * service screen): read once, and again whenever a message moves. A failed
 * read keeps what was shown; the floor plan never waits on it.
 */
export function useFloorMessages(venueId: string | null): [StationMessage[], () => void] {
    const [messages, setMessages] = useState<StationMessage[]>([]);
    const load = useCallback(() => {
        if (!venueId) return;
        readMessagesAction({ venueId, at: "floor" })
            .then((answer) => (answer.ok ? setMessages(answer.messages) : undefined))
            .catch(() => undefined);
    }, [venueId]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load, ["kitchen"]);
    return [messages, load];
}

/** What was sent to this place and not taken yet, above the work. Draws nothing when there is none. */
/** Two at a time: more would push the first ticket and its button off a 768 px screen. Got it brings up the next. */
const SHOWN = 2;

export function MessageStrip(props: {
    /** Where this screen is: a station, the floor, or null for the kitchen screen on every station. */
    at: MessagePlace | null;
    messages: readonly StationMessage[];
    /** Read again after a "Got it". */
    onChange: () => void;
    sound: boolean;
    className?: string;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());
    const incoming = useMemo(
        () => props.messages.filter((m) => isFor(m, props.at) && !m.ackAt && !taken.has(m.id)),
        [props.messages, props.at, taken]
    );

    // Only a message that arrived while this screen was open chimes; the ones on screen at load do not.
    const heard = useRef<Set<string> | null>(null);
    useEffect(() => {
        const ids = new Set(incoming.map((m) => m.id));
        if (heard.current && props.sound && [...ids].some((id) => !heard.current!.has(id)))
            chime(MESSAGE_NOTES);
        heard.current = new Set([...(heard.current ?? []), ...ids]);
    }, [incoming, props.sound]);

    const ack = (message: StationMessage) => {
        setTaken((all) => new Set([...all, message.id]));
        unwrap(() => ackMessageAction({ id: message.id }), t("errors.saveFailed"))
            .then(props.onChange)
            .catch((caught: Error) => {
                setTaken((all) => new Set([...all].filter((id) => id !== message.id)));
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    if (incoming.length === 0) return null;
    return (
        <ul
            aria-label={t("messages.incoming")}
            className={cn("flex min-w-0 shrink-0 flex-col gap-2", props.className)}
        >
            {incoming.slice(0, SHOWN).map((m) => (
                <li
                    key={m.id}
                    className="flex min-w-0 items-center gap-3 rounded-lg border border-amber-500 bg-amber-50 px-3 py-2 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100"
                >
                    <MessageSquare className="size-5 shrink-0" aria-hidden />
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="break-words text-base font-semibold 2xl:text-2xl">
                            {m.body}
                        </span>
                        <span
                            className="truncate text-xs opacity-80 2xl:text-base"
                            title={m.fromName}
                        >
                            {t("messages.fromLine", {
                                name: m.fromName || t(`messages.places.${m.from}`),
                                time: format.time(m.at)
                            })}
                        </span>
                    </span>
                    <Button
                        className={cn(TOUCH, "shrink-0")}
                        variant="outline"
                        onClick={() => ack(m)}
                    >
                        <Check aria-hidden /> {t("messages.ack")}
                    </Button>
                </li>
            ))}
            {incoming.length > SHOWN ? (
                <li className="text-xs text-muted-foreground">
                    {t("messages.more", { count: incoming.length - SHOWN })}
                </li>
            ) : null}
        </ul>
    );
}

/** The toolbar's "Message" button and the form it opens. */
export function MessageButton(props: {
    venueId: string | null;
    at: MessagePlace | null;
    messages: readonly StationMessage[];
    onSent: () => void;
}) {
    const t = useHospitalityT();
    const [writing, setWriting] = useState(false);
    const from: MessagePlace = props.at ?? "kitchen";
    return (
        <>
            <Button
                className={cn(TOUCH, "shrink-0")}
                variant="outline"
                onClick={() => setWriting(true)}
            >
                <MessageSquare aria-hidden /> {t("messages.send")}
            </Button>
            {writing ? (
                <MessageDialog
                    venueId={props.venueId}
                    from={from}
                    sent={props.messages.filter((m) => m.from === from).slice(0, 5)}
                    onClose={() => setWriting(false)}
                    onSent={props.onSent}
                />
            ) : null}
        </>
    );
}

function MessageDialog(props: {
    venueId: string | null;
    from: MessagePlace;
    sent: readonly StationMessage[];
    onClose: () => void;
    onSent: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const places = MESSAGE_PLACES.filter((p) => p !== props.from);
    const [to, setTo] = useState<MessagePlace>(places[0]!);
    const [text, setText] = useState("");
    const [pending, setPending] = useState(false);
    const body = normalizeMessage(text);
    const tooLong = body.length > MESSAGE_MAX;

    const send = (words: string) => {
        const clean = normalizeMessage(words);
        if (!clean || clean.length > MESSAGE_MAX || pending) return;
        setPending(true);
        unwrap(
            () =>
                sendMessageAction({
                    id: randomUuid(),
                    venueId: props.venueId,
                    to,
                    from: props.from,
                    body: clean
                }),
            t("errors.saveFailed")
        )
            .then(() => {
                toast.show({ title: t("messages.sent", { place: t(`messages.places.${to}`) }) });
                props.onSent();
                props.onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("messages.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <div
                        role="radiogroup"
                        aria-label={t("messages.to")}
                        className="flex min-w-0 flex-wrap gap-2"
                    >
                        {places.map((p) => (
                            <Button
                                key={p}
                                role="radio"
                                aria-checked={p === to}
                                className={TOUCH}
                                variant={p === to ? "secondary" : "outline"}
                                onClick={() => setTo(p)}
                            >
                                {t(`messages.places.${p}`)}
                            </Button>
                        ))}
                    </div>
                    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                        {PRESETS[props.from].map((key) => (
                            <Button
                                key={key}
                                className={cn(TOUCH, "min-w-0 justify-start")}
                                variant="outline"
                                disabled={pending}
                                onClick={() => send(t(`messages.presets.${key}`))}
                            >
                                <span className="min-w-0 truncate">
                                    {t(`messages.presets.${key}`)}
                                </span>
                            </Button>
                        ))}
                    </div>
                    <form
                        className="flex min-w-0 gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            send(text);
                        }}
                    >
                        <Input
                            className="min-w-0 flex-1"
                            aria-label={t("messages.own")}
                            placeholder={t("messages.ownHint")}
                            value={text}
                            maxLength={MESSAGE_MAX + 20}
                            aria-invalid={tooLong || undefined}
                            onChange={(event) => setText(event.target.value)}
                        />
                        <Button
                            type="submit"
                            className={TOUCH}
                            data-primary-action
                            disabled={!body || tooLong || pending}
                        >
                            {t("messages.sendShort")}
                        </Button>
                    </form>
                    {tooLong ? (
                        <p className="text-sm text-danger-ink">
                            {t("messages.tooLong", { count: MESSAGE_MAX })}
                        </p>
                    ) : null}
                    {props.sent.length > 0 ? (
                        <section
                            className="flex min-w-0 flex-col gap-1"
                            aria-label={t("messages.lastSent")}
                        >
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                {t("messages.lastSent")}
                            </h3>
                            <ul className="flex min-w-0 flex-col gap-1 text-sm">
                                {props.sent.map((m) => (
                                    <li key={m.id} className="flex min-w-0 items-baseline gap-2">
                                        <span className="min-w-0 flex-1 truncate" title={m.body}>
                                            {m.body}
                                        </span>
                                        <span
                                            className={cn(
                                                "shrink-0 text-xs",
                                                m.ackAt
                                                    ? "text-green-700 dark:text-green-400"
                                                    : "text-muted-foreground"
                                            )}
                                        >
                                            {m.ackAt
                                                ? t("messages.seenBy", {
                                                      name:
                                                          m.ackByName ||
                                                          t(`messages.places.${m.to}`),
                                                      time: format.time(m.ackAt)
                                                  })
                                                : t("messages.notSeen", {
                                                      place: t(`messages.places.${m.to}`)
                                                  })}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    ) : null}
                </div>
            </DialogContent>
        </Dialog>
    );
}
