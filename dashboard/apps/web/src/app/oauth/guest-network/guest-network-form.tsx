"use client";

/**
 * The password is proved over OPAQUE with the dashboard sign-in's own password
 * worker (`prove.ts`). The form is posted as it is only when the server says the
 * account is not on OPAQUE yet, and it has nowhere to post to before that: the
 * button waits for the script, so a sheet that cannot run it sends nothing.
 */

import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Checkbox,
    Input,
    settingType,
    cn
} from "@polaris/ui";
import { knownProblem, prove, type Problem } from "./prove";

const ROUTE = "/api/router/portal/account";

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
    const [error, setError] = useState<Problem | null>(problem === null ? null : knownProblem(problem));
    const [ready, setReady] = useState(false);
    useEffect(() => setReady(true), []);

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
        if ("legacy" in result) {
            form.action = ROUTE;
            return form.submit();
        }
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
                    <noscript>
                        <p className={settingType.error}>{t("guestNetwork.problems.noProof")}</p>
                    </noscript>
                    {network ? (
                        <form method="post" onSubmit={submit} className="flex flex-col gap-3">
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
                                        <Checkbox name="accept" required />
                                        {t("guestNetwork.accept")}
                                    </label>
                                </>
                            ) : null}
                            <Button type="submit" disabled={busy || !ready}>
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
