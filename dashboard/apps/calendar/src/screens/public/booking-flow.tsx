"use client";

/**
 * A booking page as a visitor uses it: pick a time, say who you are and answer
 * the page's questions, then confirm from the email. Nothing is booked until
 * the address is confirmed; until then the time is only held.
 */

import { useEffect, useState } from "react";
import { browserZone } from "../time";
import { useCalendarT } from "../i18n";
import { FieldRow, Linkified } from "../ui";
import { hostUi } from "@polaris/app-host/client";
import { SlotPicker, type InitialSlots } from "./booking-slot-picker";
import {
    requestBookingAction,
    unlockBookingPageAction,
    visitorContextAction
} from "../../actions/booking";
import { Button, Checkbox, Input, Select, Textarea } from "@polaris/ui";
import { ArrowLeft, Clock, Lock, MapPin, Mail, Users } from "lucide-react";
import { formatRange, HostBadge, PublicFrame, StatusNote, useIssueText } from "./kit";
import type { PublicBookingPage, SlotView } from "../../lib/scheduling-wire";
import {
    answersSchemaFor,
    bookingRequestSchema,
    CHECKED,
    MULTI_SEPARATOR,
    normalizeAddress,
    normalizePersonName
} from "../../lib/scheduling-schemas";

/** Who the page books time with, as the top of the page shows them. */
export function HostLine({ page }: { page: PublicBookingPage }) {
    const t = useCalendarT();
    if (!page.ownerName) return null;
    return (
        <div className="flex min-w-0 items-center gap-3">
            <HostBadge name={page.ownerName} avatar={page.ownerAvatar} />
            <span className="min-w-0 truncate text-muted-foreground">
                {t("booking.with", { name: page.ownerName })}
            </span>
        </div>
    );
}

/** What the page says about itself above the picker. */
export function BookingSummary({ page }: { page: PublicBookingPage }) {
    const t = useCalendarT();
    return (
        <div className="flex flex-col gap-1.5 text-muted-foreground">
            <span className="flex items-center gap-1.5">
                <Clock className="size-4" />
                {t("bookingPage.minutes", { n: page.durationMinutes })}
            </span>
            {page.seats > 1 ? (
                <span className="flex items-center gap-1.5">
                    <Users className="size-4" />
                    {t("booking.groupSeats", { n: page.seats })}
                </span>
            ) : null}
            {page.location ? (
                <span className="flex min-w-0 items-center gap-1.5">
                    <MapPin className="size-4" />
                    <span className="break-words">{page.location}</span>
                </span>
            ) : null}
            {page.description ? (
                <Linkified text={page.description} className="text-muted-foreground" />
            ) : null}
        </div>
    );
}

export function BookingFlow({
    page: given,
    initial = null
}: {
    page: PublicBookingPage;
    initial?: InitialSlots | null;
}) {
    const t = useCalendarT();
    const issueText = useIssueText();
    const locale = hostUi.i18nProvider.useLocale();
    const [page, setPage] = useState(given);
    const [code, setCode] = useState("");
    const [unlocking, setUnlocking] = useState(false);
    const [website, setWebsite] = useState("");
    const [busy, setBusy] = useState<readonly SlotView[]>([]);
    const [zone, setZone] = useState(browserZone);
    const [slot, setSlot] = useState<SlotView | null>(null);
    const [name, setName] = useState("");
    const [email, setEmail] = useState("");
    const [note, setNote] = useState("");
    const [answers, setAnswers] = useState<Record<string, string>>({});
    const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
    const [attempted, setAttempted] = useState(false);
    const [sending, setSending] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [sentTo, setSentTo] = useState<string | null>(null);
    const [revision, setRevision] = useState(0);

    // A visitor signed in to Polaris: their name and address are filled in,
    // and the times their own calendars are busy are marked. Busy time only -
    // never what it is.
    useEffect(() => {
        if (page.locked) return;
        const now = Date.now();
        void visitorContextAction({
            from: new Date(now).toISOString(),
            to: new Date(now + 41 * 86_400_000).toISOString()
        })
            .then((answer) => {
                if (!answer.ok || !answer.person) return;
                const person = answer.person;
                setName((current) => current || person.name);
                setEmail((current) => current || person.email);
                setBusy(answer.busy);
            })
            .catch(() => undefined);
    }, [page.locked]);

    async function unlock() {
        if (unlocking || code.trim() === "") return;
        setUnlocking(true);
        setProblem(null);
        const answer = await hostUi.runAction.runAction(
            () => unlockBookingPageAction({ slug: page.slug, code }),
            setProblem
        );
        setUnlocking(false);
        if (!answer) return;
        if (!answer.ok) {
            setProblem(answer.error);
            return;
        }
        setPage(answer.page);
    }

    const request = bookingRequestSchema.safeParse({
        slug: page.slug,
        start: slot?.start ?? "",
        name,
        email,
        note,
        answers,
        timezone: zone,
        code,
        website
    });
    const answered = answersSchemaFor(page.questions).safeParse(answers);
    const valid = request.success && answered.success;

    const errorOf = (field: string, value: string): string | null => {
        if (!touched.has(field) && !attempted) return null;
        if (!attempted && value.trim() === "") return null;
        const source = field.startsWith("q:")
            ? answered.success
                ? []
                : answered.error.issues
            : request.success
              ? []
              : request.error.issues;
        const key = field.startsWith("q:") ? field.slice(2) : field;
        const found = source.filter((issue) => issue.path[0] === key);
        return found.length > 0 ? issueText(found) : null;
    };
    const touch = (field: string) => setTouched((current) => new Set(current).add(field));

    async function submit() {
        if (!slot || sending) return;
        if (!valid) {
            setAttempted(true);
            return;
        }
        setSending(true);
        setProblem(null);
        const answer = await hostUi.runAction.runAction(
            () =>
                requestBookingAction({
                    slug: page.slug,
                    start: slot.start,
                    name,
                    email,
                    note,
                    answers,
                    timezone: zone,
                    code,
                    website
                }),
            setProblem
        );
        setSending(false);
        if (!answer) return;
        if (!answer.ok) {
            setProblem(answer.error);
            // Whatever the reason, the times on offer may have moved.
            setRevision((value) => value + 1);
            return;
        }
        setSentTo(answer.email);
    }

    if (sentTo && slot) {
        return (
            <PublicFrame title={page.title} subtitle={<HostLine page={page} />}>
                <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
                    <span className="flex items-center gap-2 font-medium">
                        <Mail className="size-4" />
                        {t("booking.checkEmailTitle")}
                    </span>
                    <p className="text-muted-foreground">
                        {t("booking.checkEmailBody", { email: sentTo })}
                    </p>
                    <p>{formatRange(slot.start, slot.end, zone, locale)}</p>
                    <p className="text-xs text-foreground-subtle">{t("booking.checkEmailHint")}</p>
                    {page.requiresApproval ? (
                        <p className="text-xs text-foreground-subtle">{t("booking.approvalHint")}</p>
                    ) : null}
                </div>
            </PublicFrame>
        );
    }

    return (
        <PublicFrame title={page.title} subtitle={<HostLine page={page} />} wide>
            <BookingSummary page={page} />
            {problem ? <StatusNote tone="danger">{problem}</StatusNote> : null}
            {page.locked ? (
                <form
                    className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void unlock();
                    }}
                >
                    <span className="flex items-center gap-2 font-medium">
                        <Lock className="size-4" />
                        {t("booking.codeTitle")}
                    </span>
                    <FieldRow label={`${t("booking.codeLabel")} *`} htmlFor="bk-code">
                        <Input
                            id="bk-code"
                            // The host's shared access code, typed to open the page.
                            // enigma:allow-no-breach-check enigma:allow-identity-password
                            type="password"
                            value={code}
                            onChange={(event) => setCode(event.target.value)}
                            autoComplete="off"
                            maxLength={64}
                            aria-required
                        />
                    </FieldRow>
                    <div className="flex justify-end">
                        <Button
                            type="submit"
                            disabled={unlocking}
                            aria-disabled={code.trim() === "" || undefined}
                        >
                            {unlocking ? t("booking.sending") : t("booking.codeOpen")}
                        </Button>
                    </div>
                </form>
            ) : !slot ? (
                <section className="rounded-lg border border-border bg-card p-4">
                    <SlotPicker
                        slug={page.slug}
                        zone={zone}
                        onZoneChange={setZone}
                        horizonDays={page.horizonDays}
                        selected={null}
                        onPick={setSlot}
                        revision={revision}
                        initial={initial}
                        code={code}
                        busy={busy}
                    />
                </section>
            ) : (
                <form
                    className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                    noValidate
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">
                            {formatRange(slot.start, slot.end, zone, locale)}
                        </span>
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setSlot(null)}
                        >
                            <ArrowLeft />
                            {t("booking.otherTime")}
                        </Button>
                    </div>
                    <FieldRow
                        label={`${t("booking.name")} *`}
                        htmlFor="bk-name"
                        error={errorOf("name", name)}
                    >
                        <Input
                            id="bk-name"
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            onBlur={() => {
                                setName(normalizePersonName(name));
                                touch("name");
                            }}
                            autoComplete="name"
                            autoCapitalize="words"
                            maxLength={120}
                            aria-required
                        />
                    </FieldRow>
                    <FieldRow
                        label={`${t("booking.email")} *`}
                        htmlFor="bk-email"
                        error={errorOf("email", email)}
                    >
                        <Input
                            id="bk-email"
                            type="email"
                            value={email}
                            onChange={(event) => setEmail(event.target.value)}
                            onBlur={() => {
                                setEmail(normalizeAddress(email));
                                touch("email");
                            }}
                            autoComplete="email"
                            maxLength={320}
                            aria-required
                        />
                    </FieldRow>
                    {page.questions.map((question) => {
                        const value = answers[question.id] ?? "";
                        const field = `q:${question.id}`;
                        const set = (next: string) => {
                            setAnswers((current) => ({ ...current, [question.id]: next }));
                            touch(field);
                        };
                        const label = question.required ? `${question.label} *` : question.label;
                        return (
                            <FieldRow
                                key={question.id}
                                label={label}
                                htmlFor={`bk-${question.id}`}
                                error={errorOf(field, value)}
                            >
                                {question.kind === "checkbox" ? (
                                    <label className="flex items-start gap-2">
                                        <Checkbox
                                            id={`bk-${question.id}`}
                                            checked={value === CHECKED}
                                            onChange={(event) =>
                                                set(event.target.checked ? CHECKED : "")
                                            }
                                        />
                                        <span className="min-w-0 break-words">{question.label}</span>
                                    </label>
                                ) : question.kind === "radio" || question.kind === "multi" ? (
                                    <div
                                        id={`bk-${question.id}`}
                                        role={question.kind === "radio" ? "radiogroup" : "group"}
                                        aria-label={question.label}
                                        className="flex flex-col gap-1.5"
                                    >
                                        {question.options.map((option) => {
                                            const picked =
                                                question.kind === "radio"
                                                    ? value === option
                                                    : value.split(MULTI_SEPARATOR).includes(option);
                                            const toggle = () => {
                                                if (question.kind === "radio") return set(option);
                                                const list = value
                                                    .split(MULTI_SEPARATOR)
                                                    .filter(Boolean);
                                                set(
                                                    (picked
                                                        ? list.filter((entry) => entry !== option)
                                                        : [...list, option]
                                                    ).join(MULTI_SEPARATOR)
                                                );
                                            };
                                            return (
                                                <label
                                                    key={option}
                                                    className="flex min-w-0 items-start gap-2"
                                                >
                                                    <input
                                                        type={question.kind === "radio" ? "radio" : "checkbox"}
                                                        name={`bk-${question.id}`}
                                                        checked={picked}
                                                        onChange={toggle}
                                                        className="mt-1 accent-primary"
                                                    />
                                                    <span className="min-w-0 break-words">{option}</span>
                                                </label>
                                            );
                                        })}
                                    </div>
                                ) : question.kind === "phone" ? (
                                    <Input
                                        id={`bk-${question.id}`}
                                        type="tel"
                                        inputMode="tel"
                                        autoComplete="tel"
                                        value={value}
                                        onChange={(event) => set(event.target.value)}
                                        onBlur={() => touch(field)}
                                        maxLength={32}
                                    />
                                ) : question.kind === "long" ? (
                                    <Textarea
                                        id={`bk-${question.id}`}
                                        value={value}
                                        onChange={(event) => set(event.target.value)}
                                        rows={3}
                                        maxLength={4000}
                                    />
                                ) : question.kind === "choice" ? (
                                    <Select
                                        id={`bk-${question.id}`}
                                        value={value}
                                        onValueChange={set}
                                        options={question.options.map((option) => ({
                                            value: option,
                                            label: option
                                        }))}
                                        placeholder={t("booking.pickOne")}
                                        aria-label={question.label}
                                        className="w-full"
                                    />
                                ) : (
                                    <Input
                                        id={`bk-${question.id}`}
                                        value={value}
                                        onChange={(event) => set(event.target.value)}
                                        onBlur={() => touch(field)}
                                        maxLength={500}
                                    />
                                )}
                            </FieldRow>
                        );
                    })}
                    <FieldRow
                        label={t("booking.noteLabel")}
                        htmlFor="bk-note"
                        error={errorOf("note", note)}
                    >
                        <Textarea
                            id="bk-note"
                            value={note}
                            onChange={(event) => setNote(event.target.value)}
                            rows={3}
                            maxLength={2000}
                        />
                    </FieldRow>
                    {/* Nobody sees or fills this; a script that fills every field does. */}
                    <div aria-hidden className="absolute -start-[9999px] size-px overflow-hidden">
                        <label htmlFor="bk-website">{t("booking.honeypot")}</label>
                        <input
                            id="bk-website"
                            name="website"
                            tabIndex={-1}
                            autoComplete="off"
                            value={website}
                            onChange={(event) => setWebsite(event.target.value)}
                        />
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        {attempted && !valid ? (
                            <span className="me-auto text-xs text-danger">
                                {t("booking.fixFirst")}
                            </span>
                        ) : null}
                        <Button
                            type="submit"
                            disabled={sending}
                            aria-disabled={!valid || undefined}
                        >
                            {sending ? t("booking.sending") : t("booking.book")}
                        </Button>
                    </div>
                    <p className="text-xs text-foreground-subtle">
                        {t("booking.confirmHint")}
                        {page.requiresApproval ? ` ${t("booking.approvalHint")}` : ""}
                    </p>
                </form>
            )}
        </PublicFrame>
    );
}
