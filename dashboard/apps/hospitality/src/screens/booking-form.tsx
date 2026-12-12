"use client";

/**
 * The guest's booking form: name, phone, party, day and time, a note. Every
 * field is checked as it is typed against the same schema the server uses; an
 * empty field is marked required, never called wrong. The send carries an id
 * made once per booking, so a retry after a dropped connection books once.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { Minus, Plus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { normalizeGuest } from "../model/reservations";
import { Button, Input, Textarea, cn } from "@polaris/ui";
import {
    bookingFields,
    type BookingAnswer,
    type BookingPage,
    type BookingRefusal
} from "../model/public-booking";

export interface BookingWords {
    readonly title: string;
    readonly name: string;
    readonly phone: string;
    readonly phoneHint: string;
    readonly party: string;
    readonly fewer: string;
    readonly more: string;
    readonly day: string;
    readonly time: string;
    readonly note: string;
    readonly notePlaceholder: string;
    readonly required: string;
    readonly invalidName: string;
    readonly invalidPhone: string;
    readonly invalidDay: string;
    readonly invalidTime: string;
    readonly send: string;
    readonly sending: string;
    readonly doneTitle: string;
    /** Keeps `{name}`, `{party}` and `{when}` for the page to fill. */
    readonly done: string;
    readonly another: string;
    /** Keeps `{count}`. */
    readonly maxParty: string;
    /** Keeps `{venue}`. */
    readonly privacy: string;
    readonly errors: Readonly<
        Record<BookingRefusal | "gone" | "invalid" | "slow" | "offline", string>
    >;
}

type Field = "name" | "phone" | "day" | "time";

const fill = (text: string, values: Record<string, string | number>) =>
    text.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? String(values[key]) : all));

export function BookingForm(props: {
    slug: string;
    page: BookingPage;
    locale: string;
    words: BookingWords;
}) {
    const { page, words } = props;
    const [name, setName] = useState("");
    const [phone, setPhone] = useState("");
    const [party, setParty] = useState(Math.min(2, page.maxParty));
    const [day, setDay] = useState(page.today);
    const [time, setTime] = useState("");
    const [note, setNote] = useState("");
    const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
    const [sending, setSending] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);
    const [booked, setBooked] = useState<{ at: string; name: string; party: number } | null>(null);
    const id = useRef<string>(randomUuid());

    const values = useMemo(
        () => normalizeGuest({ name, phone, note, partySize: party, day, time }),
        [name, phone, note, party, day, time]
    );
    const issues = useMemo(() => {
        const parsed = bookingFields.safeParse(values);
        const found = new Set<string>();
        if (!parsed.success)
            for (const issue of parsed.error.issues) found.add(String(issue.path[0]));
        if (values.day && (values.day < page.today || values.day > page.lastDay)) found.add("day");
        return found;
    }, [values, page.today, page.lastDay]);

    /** Empty is incomplete (marked required); a typed value that fails is invalid. */
    const problem = (field: Field, raw: string, invalid: string): string | null => {
        if (!touched[field] || !issues.has(field)) return null;
        return raw.trim() ? invalid : words.required;
    };
    const ready = issues.size === 0;

    const send = () => {
        setTouched({ name: true, phone: true, day: true, time: true });
        if (!ready || sending) return;
        setSending(true);
        setRefused(null);
        fetch("/api/hospitality/booking", {
            method: "POST",
            headers: { "content-type": "application/json" },
            cache: "no-store",
            body: JSON.stringify({ ...values, slug: props.slug, id: id.current })
        })
            .then(async (answer) => {
                if (answer.status === 429) return setRefused(words.errors.slow);
                const body = (await answer.json().catch(() => null)) as BookingAnswer | null;
                if (body?.ok) {
                    setBooked({ at: body.at, name: values.name, party: values.partySize });
                    id.current = randomUuid();
                    return;
                }
                setRefused(words.errors[body && !body.ok ? body.error : "invalid"]);
            })
            .catch(() => setRefused(words.errors.offline))
            .finally(() => setSending(false));
    };

    if (booked) {
        const when = new Intl.DateTimeFormat(props.locale, {
            dateStyle: "full",
            timeStyle: "short"
        }).format(new Date(`${day}T${time}:00`));
        return (
            <section
                className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-5"
                aria-live="polite"
            >
                <h1 className="text-lg font-semibold">{words.doneTitle}</h1>
                <p className="text-sm">
                    {fill(words.done, { name: booked.name, party: booked.party, when })}
                </p>
                <Button
                    variant="outline"
                    className="self-start"
                    onClick={() => {
                        setBooked(null);
                        setTime("");
                        setNote("");
                        setTouched({});
                    }}
                >
                    {words.another}
                </Button>
            </section>
        );
    }

    const nameProblem = problem("name", name, words.invalidName);
    const phoneProblem = problem("phone", phone, words.invalidPhone);
    const dayProblem = problem("day", day, words.invalidDay);
    const timeProblem = problem("time", time, words.invalidTime);

    return (
        <form
            className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-background p-5"
            noValidate
            onSubmit={(event) => {
                event.preventDefault();
                send();
            }}
        >
            <header className="flex min-w-0 flex-col gap-1">
                <h1 className="truncate text-lg font-semibold" title={page.venue.name}>
                    {page.venue.name}
                </h1>
                {page.venue.address ? (
                    <p className="text-sm break-words text-muted-foreground">
                        {page.venue.address}
                    </p>
                ) : null}
                <p className="text-sm font-medium">{words.title}</p>
            </header>
            <Labelled id="booking-name" label={words.name} problem={nameProblem}>
                <Input
                    id="booking-name"
                    autoCapitalize="words"
                    autoComplete="name"
                    maxLength={80}
                    value={name}
                    aria-required
                    aria-invalid={nameProblem ? true : undefined}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => {
                        setName((typed) => normalizeGuest({ name: typed }).name);
                        setTouched((s) => ({ ...s, name: true }));
                    }}
                />
            </Labelled>
            <Labelled
                id="booking-phone"
                label={words.phone}
                hint={words.phoneHint}
                problem={phoneProblem}
            >
                <Input
                    id="booking-phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    maxLength={24}
                    value={phone}
                    aria-required
                    aria-invalid={phoneProblem ? true : undefined}
                    onChange={(e) => setPhone(e.target.value)}
                    onBlur={() => setTouched((s) => ({ ...s, phone: true }))}
                />
            </Labelled>
            <div className="flex min-w-0 flex-col gap-1">
                <span className="text-sm font-medium" id="booking-party">
                    {words.party}
                </span>
                <div
                    className="flex items-center gap-3"
                    role="group"
                    aria-labelledby="booking-party"
                >
                    <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label={words.fewer}
                        disabled={party <= 1}
                        onClick={() => setParty((n) => Math.max(1, n - 1))}
                    >
                        <Minus aria-hidden />
                    </Button>
                    <output
                        className="min-w-8 text-center text-lg font-semibold tabular-nums"
                        aria-live="polite"
                    >
                        {party}
                    </output>
                    <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label={words.more}
                        disabled={party >= page.maxParty}
                        onClick={() => setParty((n) => Math.min(page.maxParty, n + 1))}
                    >
                        <Plus aria-hidden />
                    </Button>
                </div>
                {party >= page.maxParty ? (
                    <p className="text-xs text-muted-foreground">
                        {fill(words.maxParty, { count: page.maxParty })}
                    </p>
                ) : null}
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                <Labelled id="booking-day" label={words.day} problem={dayProblem}>
                    <Input
                        id="booking-day"
                        type="date"
                        min={page.today}
                        max={page.lastDay}
                        value={day}
                        aria-required
                        aria-invalid={dayProblem ? true : undefined}
                        onChange={(e) => setDay(e.target.value)}
                        onBlur={() => setTouched((s) => ({ ...s, day: true }))}
                    />
                </Labelled>
                <Labelled id="booking-time" label={words.time} problem={timeProblem}>
                    <Input
                        id="booking-time"
                        type="time"
                        step={900}
                        value={time}
                        aria-required
                        aria-invalid={timeProblem ? true : undefined}
                        onChange={(e) => setTime(e.target.value)}
                        onBlur={() => setTouched((s) => ({ ...s, time: true }))}
                    />
                </Labelled>
            </div>
            <Labelled id="booking-note" label={words.note}>
                <Textarea
                    id="booking-note"
                    maxLength={300}
                    rows={2}
                    placeholder={words.notePlaceholder}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                />
            </Labelled>
            {refused ? (
                <p role="alert" className="text-sm text-danger">
                    {refused}
                </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
                {fill(words.privacy, { venue: page.venue.name })}
            </p>
            <Button
                type="submit"
                aria-disabled={!ready || sending}
                className={cn(!ready && "opacity-60")}
                disabled={sending}
            >
                {sending ? words.sending : words.send}
            </Button>
        </form>
    );
}

function Labelled(props: {
    id: string;
    label: string;
    hint?: string;
    problem?: string | null;
    children: React.ReactNode;
}) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={props.id} className="text-sm font-medium">
                {props.label}
            </label>
            {props.children}
            {props.problem ? (
                <p className="text-xs text-danger">{props.problem}</p>
            ) : props.hint ? (
                <p className="text-xs text-muted-foreground">{props.hint}</p>
            ) : null}
        </div>
    );
}
