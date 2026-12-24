"use client";

/**
 * A routing form as a visitor answers it: a few questions, then the booking
 * page the answers lead to, with what they typed filled in - or the owner's
 * message when no page fits.
 */

import { useState } from "react";
import { useCalendarT } from "../i18n";
import { FieldRow, Linkified } from "../ui";
import { Button, Input } from "@polaris/ui";
import { QuestionInput } from "./booking-flow";
import { hostUi } from "@polaris/app-host/client";
import { routeVisitorAction } from "../../actions/routing";
import type { PublicRoutingForm } from "../../lib/scheduling-wire";
import { HostBadge, PublicFrame, StatusNote, useIssueText } from "./kit";
import {
    answersSchemaFor,
    emailSchema,
    normalizeAddress,
    normalizePersonName,
    personNameSchema
} from "../../lib/scheduling-schemas";

export function RoutingFlow({
    form,
    prefill
}: {
    form: PublicRoutingForm;
    /** Answers the address carried (`?a1=`), by question id, and name and email. */
    prefill: { name: string; email: string; answers: Readonly<Record<string, string>> };
}) {
    const t = useCalendarT();
    const issueText = useIssueText();
    const [answers, setAnswers] = useState<Record<string, string>>(() => ({ ...prefill.answers }));
    const [name, setName] = useState(prefill.name);
    const [email, setEmail] = useState(prefill.email);
    const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
    const [attempted, setAttempted] = useState(false);
    const [sending, setSending] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [message, setMessage] = useState<string | null>(null);

    const answered = answersSchemaFor(form.questions).safeParse(answers);
    const named = personNameSchema.safeParse(name);
    const mailed = emailSchema.safeParse(email);
    const valid = answered.success && (!form.askContact || (named.success && mailed.success));
    const touch = (field: string) => setTouched((current) => new Set(current).add(field));
    const shown = (field: string, value: string) =>
        attempted || (touched.has(field) && value.trim() !== "");
    const questionError = (id: string, value: string) => {
        if (!shown(`q:${id}`, value) || answered.success) return null;
        const found = answered.error.issues.filter((issue) => issue.path[0] === id);
        return found.length > 0 ? issueText(found) : null;
    };

    async function submit() {
        if (sending) return;
        if (!valid) {
            setAttempted(true);
            return;
        }
        setSending(true);
        setProblem(null);
        const answer = await hostUi.runAction.runAction(
            () => routeVisitorAction({ slug: form.slug, answers, name, email }),
            setProblem
        );
        setSending(false);
        if (!answer) return;
        if (!answer.ok) return setProblem(answer.error);
        if (answer.kind === "page") window.location.assign(answer.href);
        else setMessage(answer.text);
    }

    const subtitle = form.ownerName ? (
        <div className="flex min-w-0 items-center gap-3">
            <HostBadge name={form.ownerName} avatar={form.ownerAvatar} />
            <span className="min-w-0 truncate text-muted-foreground" title={form.ownerName}>{form.ownerName}</span>
        </div>
    ) : null;

    if (message !== null) {
        return (
            <PublicFrame title={form.title} subtitle={subtitle}>
                <div className="rounded-lg border border-border bg-card p-4">
                    <Linkified text={message} />
                </div>
            </PublicFrame>
        );
    }

    return (
        <PublicFrame title={form.title} subtitle={subtitle}>
            {form.description ? (
                <Linkified text={form.description} className="text-muted-foreground" />
            ) : null}
            {problem ? <StatusNote tone="danger">{problem}</StatusNote> : null}
            <form
                className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4"
                onSubmit={(event) => {
                    event.preventDefault();
                    void submit();
                }}
                noValidate
            >
                {form.askContact ? (
                    <>
                        <FieldRow
                            label={`${t("booking.name")} *`}
                            htmlFor="rt-name"
                            error={shown("name", name) && !named.success ? issueText(named.error.issues) : null}
                        >
                            <Input
                                id="rt-name"
                                value={name}
                                onChange={(event) => setName(event.target.value)}
                                onBlur={() => {
                                    setName(normalizePersonName(name));
                                    touch("name");
                                }}
                                autoComplete="name"
                                autoCapitalize="words"
                                autoCorrect="off"
                                spellCheck={false}
                                maxLength={120}
                                aria-required
                            />
                        </FieldRow>
                        <FieldRow
                            label={`${t("booking.email")} *`}
                            htmlFor="rt-email"
                            error={shown("email", email) && !mailed.success ? issueText(mailed.error.issues) : null}
                        >
                            <Input
                                id="rt-email"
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
                    </>
                ) : null}
                {form.questions.map((question) => {
                    const value = answers[question.id] ?? "";
                    return (
                        <FieldRow
                            key={question.id}
                            label={question.required ? `${question.label} *` : question.label}
                            htmlFor={`bk-${question.id}`}
                            error={questionError(question.id, value)}
                        >
                            <QuestionInput
                                question={question}
                                value={value}
                                set={(next) => {
                                    setAnswers((current) => ({ ...current, [question.id]: next }));
                                    touch(`q:${question.id}`);
                                }}
                                onBlur={() => touch(`q:${question.id}`)}
                            />
                        </FieldRow>
                    );
                })}
                <div className="flex flex-wrap items-center justify-end gap-2">
                    {attempted && !valid ? (
                        <span className="me-auto text-xs text-danger">{t("booking.fixFirst")}</span>
                    ) : null}
                    <Button type="submit" disabled={sending} aria-disabled={!valid || undefined}>
                        {sending ? t("booking.sending") : t("routing.next")}
                    </Button>
                </div>
            </form>
        </PublicFrame>
    );
}
