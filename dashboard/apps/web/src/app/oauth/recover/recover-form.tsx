"use client";

/**
 * Asking to get back into an account, and finishing the job once somebody has
 * said yes.
 *
 * The whole state of a request is the ticket, so the page keeps it in the URL:
 * closing the tab and coming back to the link picks up exactly where it left off,
 * which matters because a decision can take as long as an administrator takes.
 */

import Link from "next/link";
import { captchaProof } from "@/lib/captcha/client";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { passwordIsBreached } from "@/lib/pwned-passwords";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import * as polls from "./recover-polls";
import { Button, Card, CardBody, CardHeader, CardTitle, Input, PolarisMark } from "@polaris/ui";
import { SECURITY_QUESTION_COUNT, type AccountRecoveryStatus } from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { completeRecoveryAction, requestRecoveryAction } from "./actions";

/**
 * How often the waiting screen asks whether a decision has been made.
 *
 * Fast while somebody is sitting in front of it, because the two people in this
 * are usually in the same room or on the same call - an administrator says "done"
 * and the person is looking at a screen that has not moved. Slow once the tab has
 * been open long enough that nobody is watching it, and stopped entirely while it
 * is in the background: a page left open for a day must not spend that day asking.
 * Coming back to the tab checks straight away, so the slow tier is never the delay
 * somebody actually experiences.
 */
const POLL_MS = 3000;
const IDLE_POLL_MS = 30_000;

/** How long the screen is treated as watched. */
const ATTENTIVE_MS = 10 * 60 * 1000;

/** Long enough that the corpus is not asked about every keystroke. */
const BREACH_DEBOUNCE_MS = 500;

/** The shortest password worth asking about; the form refuses anything under 10
 *  on its own. */
const MIN_PASSWORD = 10;

type Step = "identify" | "prove" | "waiting" | "reset" | "done";

function emptyAnswers(): string[] {
    return Array.from({ length: SECURITY_QUESTION_COUNT }, () => "");
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            <Card className="w-full max-w-sm">
                <CardHeader className="items-center">
                    <PolarisMark className="mb-1" />
                    <CardTitle>{title}</CardTitle>
                </CardHeader>
                <CardBody>{children}</CardBody>
            </Card>
        </main>
    );
}

export function RecoverForm({ initialTicket }: { initialTicket: string }) {
    const router = useRouter();
    const t = useTranslations("auth");
    const tv = useTranslations("validation");
    const [step, setStep] = useState<Step>(initialTicket ? "waiting" : "identify");
    const [identifier, setIdentifier] = useState("");
    // Always the same number of boxes, for every address: the account's own
    // questions are never shown here, so this page cannot tell anybody whether
    // an address has an account, or what its owner chose to be asked.
    const [answers, setAnswers] = useState<string[]>(() => emptyAnswers());
    const [ticket, setTicket] = useState(initialTicket);
    const [status, setStatus] = useState<AccountRecoveryStatus>("pending");
    const [password, setPassword] = useState("");
    const [breached, setBreached] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);

    /** Move the ticket into the URL so the tab can be closed without losing it. */
    const rememberTicket = useCallback((value: string) => {
        setTicket(value);
        window.history.replaceState(null, "", `/oauth/recover?ticket=${encodeURIComponent(value)}`);
    }, []);

    // Ask the breach corpus as the password is typed, so the refusal arrives
    // before the submit rather than after it. The password never leaves the
    // browser - only the first five characters of its hash do - and a lookup that
    // cannot be made says nothing, because the server checks again anyway.
    useEffect(() => {
        if (step !== "reset" || password.length < MIN_PASSWORD) {
            setBreached(false);
            return;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void passwordIsBreached(password, controller.signal).then((found) => {
                if (!controller.signal.aborted) setBreached(found);
            });
        }, BREACH_DEBOUNCE_MS);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [step, password]);

    // Watch for the decision. An approved request opens the password form itself,
    // so someone who left the page open is not left refreshing it, and a link that
    // was already spent says so rather than pretending to be still waiting.
    useEffect(() => {
        if (step !== "waiting" || !ticket) return;
        let current = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const controller = new AbortController();
        const opened = Date.now();

        const check = async () => {
            // A failed ask keeps the wait going; the next one may land.
            const next = await polls.recoveryStatus(ticket, controller.signal).catch(() => null);
            if (!current || next === null) return;
            setStatus(next);
            if (next === "approved") setStep("reset");
            if (next === "used") setStep("done");
        };

        // A chain of timeouts rather than an interval: the wait changes as the
        // page ages, and a hidden tab schedules nothing at all until it is
        // looked at again.
        const ask = async () => {
            await check();
            if (!current || document.visibilityState === "hidden") return;
            const wait = Date.now() - opened < ATTENTIVE_MS ? POLL_MS : IDLE_POLL_MS;
            timer = setTimeout(() => void ask(), wait);
        };

        const onVisible = () => {
            if (!current || document.visibilityState !== "visible") return;
            clearTimeout(timer);
            void ask();
        };

        void ask();
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            current = false;
            controller.abort();
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [step, ticket]);

    /** The field the error is about, which is the first one of every step here. */
    function focusFirstField(event: FormEvent) {
        (event.currentTarget as HTMLFormElement)
            .querySelector<HTMLInputElement>("input:not([hidden])")
            ?.focus();
    }

    function onIdentify(event: FormEvent) {
        event.preventDefault();
        if (!identifier.trim()) {
            setError(t("recover.errors.enterIdentifier"));
            focusFirstField(event);
            return;
        }
        setError(null);
        setStep("prove");
    }

    async function onRequest(event: FormEvent) {
        event.preventDefault();
        if (pending) return;
        // All of them or none: somebody who never set questions leaves them empty.
        const typed = answers.filter((answer) => answer.trim().length > 0);
        if (typed.length > 0 && answers.some((answer) => answer.trim().length < 2)) {
            setError(t("recover.errors.answerAll"));
            focusFirstField(event);
            return;
        }
        setPending(true);
        setError(null);
        const result = await requestRecoveryAction(
            { identifier, answers: typed.length > 0 ? answers : [] },
            await captchaProof(identifier)
        );
        setPending(false);
        if (result.error) {
            setError(result.error);
            focusFirstField(event);
            return;
        }
        rememberTicket(result.ticket);
        setStatus("pending");
        setStep("waiting");
    }

    async function onReset(event: FormEvent) {
        event.preventDefault();
        if (pending) return;
        // aria-disabled, never `disabled`, on a refused password: a disabled
        // default button makes the browser drop Enter without a word.
        if (password.length < MIN_PASSWORD) {
            setError(t("recover.errors.tooShort", { count: MIN_PASSWORD }));
            focusFirstField(event);
            return;
        }
        if (breached) {
            setError(tv("passwordBreached"));
            focusFirstField(event);
            return;
        }
        setPending(true);
        setError(null);
        const result = await completeRecoveryAction({ ticket, newPassword: password });
        setPending(false);
        if (result.error) {
            setError(result.error);
            focusFirstField(event);
            return;
        }
        setPassword("");
        setStep("done");
    }

    function startOver() {
        setStep("identify");
        setAnswers(emptyAnswers());
        setTicket("");
        setError(null);
        window.history.replaceState(null, "", "/oauth/recover");
    }

    if (step === "identify") {
        return (
            <Shell title={t("recover.title")}>
                <p className="text-sm text-muted-foreground">{t("recover.intro")}</p>
                <form onSubmit={onIdentify} noValidate className="mt-3 flex flex-col gap-3">
                    <Input
                        autoFocus
                        placeholder={t("recover.identifier")}
                        aria-label={t("recover.identifier")}
                        aria-describedby={error ? "recover-error" : undefined}
                        autoComplete="username"
                        value={identifier}
                        onChange={(event) => setIdentifier(event.target.value)}
                    />
                    {error ? (
                        <p id="recover-error" role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <Button type="submit" disabled={pending}>
                        {pending ? t("recover.checking") : t("recover.continue")}
                    </Button>
                    <Link
                        href="/oauth/login"
                        className="text-center text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                    >
                        {t("recover.backToSignIn")}
                    </Link>
                </form>
            </Shell>
        );
    }

    if (step === "prove") {
        return (
            <Shell title={t("recover.title")}>
                <p className="text-sm text-muted-foreground">{t("recover.questionsIntro")}</p>
                <form onSubmit={onRequest} noValidate className="mt-3 flex flex-col gap-3">
                    {answers.map((_, index) => (
                        <div key={index} className="flex flex-col gap-1">
                            <label className="text-sm" htmlFor={`recover-answer-${index}`}>
                                {t("recover.answerLabel", { number: index + 1 })}
                            </label>
                            <Input
                                id={`recover-answer-${index}`}
                                autoFocus={index === 0}
                                aria-describedby={error ? "recover-error" : undefined}
                                autoComplete="off"
                                value={answers[index] ?? ""}
                                onChange={(event) =>
                                    setAnswers((previous) =>
                                        previous.map((answer, at) =>
                                            at === index ? event.target.value : answer
                                        )
                                    )
                                }
                            />
                        </div>
                    ))}
                    {error ? (
                        <p id="recover-error" role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <Button type="submit" disabled={pending}>
                        {pending ? t("recover.sending") : t("recover.sendRequest")}
                    </Button>
                    <Button type="button" variant="ghost" onClick={startOver}>
                        {t("recover.differentAccount")}
                    </Button>
                </form>
            </Shell>
        );
    }

    if (step === "waiting") {
        const settled = status === "denied" || status === "expired";
        return (
            <Shell title={t("recover.waitingTitle")}>
                {settled ? (
                    <>
                        <p className="text-sm text-muted-foreground">
                            {status === "denied" ? t("recover.denied") : t("recover.expired")}
                        </p>
                        <Button className="mt-3 w-full" onClick={startOver}>
                            {t("recover.startAgain")}
                        </Button>
                    </>
                ) : (
                    <>
                        <p className="text-sm text-muted-foreground">{t("recover.asked")}</p>
                        {/* The ticket used to be printed here as a path to copy,
                            which was a credential on a screen anybody walking past
                            could read and told nobody anything the address bar was
                            not already saying. It is in the URL of this very page,
                            so the way back is to bookmark it or leave it open. */}
                        <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                            {t("recover.waiting")}
                        </p>
                        <p className="mt-3 text-xs text-muted-foreground">
                            {t("recover.bookmark")}
                        </p>
                    </>
                )}
                <Link
                    href="/oauth/login"
                    className="mt-4 block text-center text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                    {t("recover.backToSignIn")}
                </Link>
            </Shell>
        );
    }

    if (step === "reset") {
        return (
            <Shell title={t("recover.resetTitle")}>
                <p className="text-sm text-muted-foreground">{t("recover.approved")}</p>
                <form onSubmit={onReset} noValidate className="mt-3 flex flex-col gap-3">
                    {/* A password manager needs to know which account it is saving this
                        under, and there is nothing else on the form to tell it. Absent when
                        the page was opened straight from the ticket link, which is the one
                        case where the browser knows the account and this page does not. */}
                    {identifier ? (
                        <input
                            type="text"
                            autoComplete="username"
                            value={identifier}
                            readOnly
                            hidden
                        />
                    ) : null}
                    {/* enigma:allow-identity-password - this page is unauthenticated and is
                        deliberately never told whose account it is recovering, so there is no
                        identity here to compare against. The refusal runs server-side in
                        account-recovery-service, where the account is known. */}
                    <Input
                        type="password"
                        generate="account"
                        autoFocus
                        placeholder={t("recover.passwordPlaceholder", { count: MIN_PASSWORD })}
                        aria-label={t("recover.passwordPlaceholder", { count: MIN_PASSWORD })}
                        aria-describedby={
                            [breached ? "recover-breached" : null, error ? "recover-error" : null]
                                .filter(Boolean)
                                .join(" ") || undefined
                        }
                        autoComplete="new-password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        aria-invalid={breached}
                    />
                    {breached ? (
                        <p id="recover-breached" role="alert" className="text-sm text-danger">
                            {tv("passwordBreached")}
                        </p>
                    ) : null}
                    {error ? (
                        <p id="recover-error" role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <Button type="submit" disabled={pending} aria-disabled={breached}>
                        {pending ? t("recover.saving") : t("recover.setPassword")}
                    </Button>
                </form>
            </Shell>
        );
    }

    return (
        <Shell title={t("recover.doneTitle")}>
            <p className="text-sm text-muted-foreground">{t("recover.done")}</p>
            <Button className="mt-3 w-full" onClick={() => router.push("/oauth/login")}>
                {t("recover.goToSignIn")}
            </Button>
        </Shell>
    );
}
