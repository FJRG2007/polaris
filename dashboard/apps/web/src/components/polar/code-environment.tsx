"use client";

/**
 * Which Code environment a task runs in: a picker beside the repository under
 * Code's composer, and the same choice on a running session's details, where
 * a change reaches the session the next time it starts (and says so).
 *
 * A `Select`, since environments are a list drawn from data: it searches from
 * a dozen and draws at most two hundred.
 */

import { useEffect, useState, useTransition } from "react";
import { Container } from "lucide-react";
import Link from "next/link";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Select,
    cn,
    settingType
} from "@polaris/ui";
import { readPoll, sendAction } from "@/lib/poll-fetch";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { EnvironmentChoice } from "@/lib/agents/environments/code";

/** The picker's own two choices beside the environments. */
export const AUTO = "auto";
export const NONE = "none";

const LIST_ROUTE = "/api/polar/code/environments";
const SESSION_ROUTE = "/api/polar/code/environment";

let listCache: EnvironmentChoice[] | null = null;

/** The person's environments: the last list at once, then a fresh read. */
export function useCodeEnvironments(enabled: boolean): EnvironmentChoice[] | null {
    const [list, setList] = useState<EnvironmentChoice[] | null>(() => listCache);
    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        readPoll<EnvironmentChoice[]>(LIST_ROUTE, {}, controller.signal)
            .then((found) => {
                listCache = Array.isArray(found) ? found : [];
                setList(listCache);
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, [enabled]);
    return list;
}

/**
 * The environment Automatic lands on: the person's own for this repository,
 * else the organization's for it, else their default - the order the server
 * resolves in (`environmentForStart`). Pure, so the label cannot disagree.
 */
export function automaticEnvironment(
    list: readonly EnvironmentChoice[],
    repository: string | null
): EnvironmentChoice | null {
    const repo = repository?.toLowerCase() ?? null;
    const forRepo = repo ? list.filter((entry) => entry.repositories.includes(repo)) : [];
    return forRepo.find((entry) => entry.scope === "personal") ?? forRepo[0] ?? list.find((entry) => entry.isDefault) ?? null;
}

/** What the start sends for a pick: an id, "none", or null for Automatic. */
export function environmentField(value: string): string | null {
    return value === AUTO ? null : value;
}

export function CodeEnvironmentPicker({
    environments,
    value,
    onChange,
    repository,
    disabled
}: {
    environments: EnvironmentChoice[] | null;
    value: string;
    onChange: (value: string) => void;
    repository: string | null;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    // Nothing to choose between: no picker, and the start runs as it always did.
    if (!environments || environments.length === 0) return null;
    const automatic = automaticEnvironment(environments, repository);
    const options = [
        {
            value: AUTO,
            label: automatic
                ? t("environments.pick.auto", { name: automatic.name })
                : t("environments.pick.autoNone")
        },
        { value: NONE, label: t("environments.pick.none") },
        ...environments.map((entry) => ({
            value: entry.id,
            label: `${entry.name} - ${t(`environments.network.${entry.networkAccess}.name`)}`
        }))
    ];
    const known = value === AUTO || value === NONE || environments.some((entry) => entry.id === value);
    return (
        <div className="flex min-w-0 max-w-56 items-center gap-1">
            <Container className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <Select
                value={known ? value : AUTO}
                onValueChange={onChange}
                options={options}
                disabled={disabled}
                aria-label={t("environments.pick.label")}
                className="h-7 min-w-0 border-transparent bg-transparent px-1.5 text-xs"
            />
        </div>
    );
}

/** A running session's environment, and the dialog that changes it. */
export function SessionEnvironmentButton({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState(false);
    const [current, setCurrent] = useState<{ environmentId: string | null; container: boolean; live: boolean } | null>(null);
    const [picked, setPicked] = useState<string>(NONE);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);
    const [pending, startTransition] = useTransition();
    const environments = useCodeEnvironments(open);

    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        setError(null);
        setSaved(false);
        readPoll<{ environmentId: string | null; container: boolean; live: boolean } | null>(
            SESSION_ROUTE,
            { sessionId },
            controller.signal
        )
            .then((found) => {
                setCurrent(found);
                setPicked(found?.environmentId ?? NONE);
            })
            .catch(() => setError(t("environments.session.unreadable")));
        return () => controller.abort();
    }, [open, sessionId, t]);

    const save = () =>
        startTransition(async () => {
            setError(null);
            try {
                const answer = await sendAction<{ ok?: true; error?: "invalid" | "forbidden" | "rateLimited" | "notFound" | "notContainer" }>(SESSION_ROUTE, {
                    sessionId,
                    environmentId: picked === NONE ? null : picked
                });
                if (answer.error) {
                    setError(t(`environments.session.errors.${answer.error}`));
                    return;
                }
                setCurrent((before) => (before ? { ...before, environmentId: picked === NONE ? null : picked } : before));
                setSaved(true);
            } catch {
                setError(t("environments.session.unreadable"));
            }
        });

    const name = current?.environmentId
        ? (environments?.find((entry) => entry.id === current.environmentId)?.name ?? t("environments.session.unknown"))
        : t("environments.pick.none");

    return (
        <>
            <button
                type="button"
                onClick={() => setOpen(true)}
                aria-label={t("environments.session.open")}
                title={t("environments.session.open")}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:size-11"
            >
                <Container className="size-4" />
            </button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("environments.session.title")}</DialogTitle>
                        <DialogDescription>{t("environments.session.intro")}</DialogDescription>
                    </DialogHeader>
                    {current === null && !error ? (
                        <p className={cn(settingType.body, "text-muted-foreground")}>{t("environments.session.reading")}</p>
                    ) : null}
                    {current && !current.container ? (
                        <p className={settingType.hint}>{t("environments.session.notContainer")}</p>
                    ) : null}
                    {current && current.container ? (
                        <div className="flex min-w-0 flex-col gap-2">
                            <p className={settingType.body}>{t("environments.session.current", { name })}</p>
                            <Select
                                value={picked}
                                onValueChange={(next) => {
                                    setPicked(next);
                                    setSaved(false);
                                }}
                                aria-label={t("environments.pick.label")}
                                options={[
                                    { value: NONE, label: t("environments.pick.none") },
                                    ...(environments ?? []).map((entry) => ({
                                        value: entry.id,
                                        label: `${entry.name} - ${t(`environments.network.${entry.networkAccess}.name`)}`
                                    }))
                                ]}
                            />
                            <p className={settingType.hint}>
                                {current.live ? t("environments.session.nextStart") : t("environments.session.whenReopened")}
                            </p>
                            {saved ? (
                                <p role="status" className={settingType.hint}>
                                    {t("environments.session.saved")}
                                </p>
                            ) : null}
                        </div>
                    ) : null}
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <Link href="/polar/settings/environments" className={cn(settingType.body, "text-primary hover:underline")}>
                            {t("environments.session.manage")}
                        </Link>
                        <div className="flex gap-2">
                            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
                                {t("environments.session.close")}
                            </Button>
                            {current?.container ? (
                                <Button
                                    type="button"
                                    size="sm"
                                    aria-disabled={pending || picked === (current.environmentId ?? NONE)}
                                    onClick={() => !pending && picked !== (current.environmentId ?? NONE) && save()}
                                >
                                    {t("environments.session.save")}
                                </Button>
                            ) : null}
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
