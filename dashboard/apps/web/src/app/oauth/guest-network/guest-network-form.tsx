"use client";

/**
 * The password is proved over OPAQUE with the dashboard sign-in's own password
 * worker, so it never leaves this page. Only when that does not prove it (an
 * account not on OPAQUE yet) is the form posted as it is; the server refuses a
 * password sent that way for any account that is on OPAQUE.
 */

import { useState, type FormEvent } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, CardHeader, CardTitle, Input, settingType, cn } from "@polaris/ui";
import { finishPasswordLogin, startPasswordLogin } from "@/lib/chat/e2ee/password-worker-client";

const ROUTE = "/api/router/portal/account";
const PROBLEMS = [
    "account",
    "credentials",
    "denied",
    "expired",
    "invite",
    "limited",
    "router",
    "terms",
    "useCode"
] as const;
type Problem = (typeof PROBLEMS)[number];

const known = (value: unknown): Problem => PROBLEMS.find((one) => one === value) ?? "account";

async function post(body: object): Promise<Record<string, unknown>> {
    const response = await fetch(`${ROUTE}/proof`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
    return (await response.json()) as Record<string, unknown>;
}

/** Where to go next, the refusal to show, or null to post the form the old way. */
async function prove(
    ticket: string,
    identifier: string,
    password: string,
    accept: boolean
): Promise<{ next: string } | { problem: Problem } | null> {
    try {
        const started = await startPasswordLogin(password);
        const step = await post({
            op: "start",
            ticket,
            identifier,
            startLoginRequest: started.startLoginRequest
        });
        if (step.problem) return { problem: known(step.problem) };
        const finished = await finishPasswordLogin({
            state: started.state,
            loginResponse: step.loginResponse as string,
            password,
            userId: step.userId as string,
            ksfVersion: step.ksfVersion as 1 | 2
        });
        const done = await post({
            op: "finish",
            ticket,
            loginId: step.loginId,
            finishLoginRequest: finished.finishLoginRequest,
            accept
        });
        if (typeof done.next === "string") return { next: done.next };
        return done.problem === "credentials" ? null : { problem: known(done.problem) };
    } catch {
        return null;
    }
}

export function GuestNetworkForm({
    ticket,
    network,
    terms,
    problem
}: {
    ticket: string;
    network: string | null;
    terms: string;
    problem: string | null;
}) {
    const t = useTranslations("auth");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<Problem | null>(problem === null ? null : known(problem));

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const form = event.currentTarget;
        const data = new FormData(form);
        setBusy(true);
        setError(null);
        const result = await prove(
            ticket,
            String(data.get("identifier") ?? "").trim(),
            String(data.get("password") ?? ""),
            data.get("accept") === "on"
        );
        if (!result) return form.submit();
        if ("next" in result) return window.location.assign(result.next);
        setBusy(false);
        setError(result.problem);
    }

    return (
        <main className="flex min-h-dvh items-center justify-center p-4">
            <Card className="w-full max-w-sm">
                <CardHeader>
                    <CardTitle>{t("guestNetwork.title")}</CardTitle>
                    {network ? (
                        <p className={cn(settingType.hint, "break-words")}>
                            {t("guestNetwork.lead", { network })}
                        </p>
                    ) : null}
                </CardHeader>
                <CardBody className="flex flex-col gap-3">
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {t(`guestNetwork.problems.${error}`)}
                        </p>
                    ) : null}
                    {network ? (
                        <form method="post" action={ROUTE} onSubmit={submit} className="flex flex-col gap-3">
                            <input type="hidden" name="action" value="password" />
                            <input type="hidden" name="ticket" value={ticket} />
                            <label className={cn("flex flex-col gap-1", settingType.body)}>
                                {t("guestNetwork.identifier")}
                                <Input
                                    name="identifier"
                                    autoComplete="username"
                                    autoCapitalize="none"
                                    spellCheck={false}
                                    maxLength={254}
                                    required
                                />
                            </label>
                            <label className={cn("flex flex-col gap-1", settingType.body)}>
                                {t("guestNetwork.password")}
                                <Input
                                    name="password"
                                    type="password"
                                    autoComplete="current-password"
                                    maxLength={1024}
                                    required
                                />
                            </label>
                            {terms !== "" ? (
                                <>
                                    <p
                                        className={cn(
                                            "max-h-32 overflow-auto overscroll-contain whitespace-pre-wrap rounded-md border border-border p-2",
                                            settingType.small
                                        )}
                                    >
                                        {terms}
                                    </p>
                                    <label className={cn("flex items-start gap-2", settingType.body)}>
                                        <input type="checkbox" name="accept" required />
                                        {t("guestNetwork.accept")}
                                    </label>
                                </>
                            ) : null}
                            <Button type="submit" disabled={busy}>
                                {t("guestNetwork.signIn")}
                            </Button>
                            <p className={settingType.hint}>{t("guestNetwork.onlyAccess")}</p>
                            <a
                                href={`${ROUTE}?${new URLSearchParams({ t: ticket })}`}
                                className={cn("text-center underline underline-offset-2", settingType.body)}
                            >
                                {t("guestNetwork.useScan")}
                            </a>
                        </form>
                    ) : null}
                </CardBody>
            </Card>
        </main>
    );
}
