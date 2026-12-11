"use client";

/**
 * "Lost or compromised device": pick one of the account's other devices and take
 * away everything it could still use (`reportCompromisedDeviceAction`). The
 * dialog says what happens before it happens, and what it cannot undo after.
 *
 * The browser's own encrypted-chat device is read from its store after paint,
 * the same way the encrypted-chat devices card does, so it is the one device the
 * press keeps.
 */

import { useStepUpGate } from "@/components/use-step-up-gate";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { CompromiseOutcome } from "@/lib/device-sessions/compromised-device";
import {
    Button,
    Card,
    CardBody,
    Checkbox,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    settingType,
    useResetOnOpen
} from "@polaris/ui";
import { reportCompromisedDeviceAction } from "./actions";

/** One device the press can name: a device group, or a lone session. */
export interface CompromiseCandidate {
    readonly id: string;
    readonly target: { key: string } | { sessionId: string };
    readonly label: string;
    readonly os: string | null;
    readonly lastSeenAt: string | null;
}

export function CompromisedDeviceCard({
    userId,
    candidates
}: {
    userId: string;
    candidates: readonly CompromiseCandidate[];
}) {
    const t = useTranslations("accountSecurity");
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [chosen, setChosen] = useState<string | null>(null);
    const [removePasskeys, setRemovePasskeys] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [outcome, setOutcome] = useState<CompromiseOutcome | null>(null);
    const [ownSealed, setOwnSealed] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        void import("@/lib/chat/e2ee/mls-browser")
            .then(({ existingBrowserDeviceId }) => {
                if (live) setOwnSealed(existingBrowserDeviceId(userId));
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [userId]);

    const gate = useStepUpGate("device-security");

    // Every open starts with nothing chosen and the default choices.
    useResetOnOpen(open, () => {
        setChosen(null);
        setRemovePasskeys(true);
        setError(null);
        setOutcome(null);
    });

    function show(next: boolean) {
        setOpen(next);
        if (!next) gate.cancel();
    }

    const candidate = candidates.find((row) => row.id === chosen) ?? null;

    async function secure() {
        if (!candidate) return;
        setBusy(true);
        setError(null);
        const result = await gate.run(() =>
            reportCompromisedDeviceAction({
                target: candidate.target,
                label: candidate.label,
                os: candidate.os,
                keepSealedDevice: ownSealed,
                removePasskeys
            })
        );
        setBusy(false);
        if (!result) return;
        if (result.error || !result.outcome) {
            setError(result.error ?? t("sessions.compromised.failed"));
            return;
        }
        setOutcome(result.outcome);
        router.refresh();
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                    <h2 className={settingType.title}>{t("sessions.compromised.title")}</h2>
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {candidates.length > 0
                            ? t("sessions.compromised.intro")
                            : t("sessions.compromised.none")}
                    </p>
                </div>
                <Button
                    variant="danger"
                    className="shrink-0"
                    disabled={candidates.length === 0}
                    onClick={() => show(true)}
                >
                    <ShieldAlert className="size-4" />
                    {t("sessions.compromised.open")}
                </Button>
            </CardBody>

            <Dialog open={open} onOpenChange={show}>
                <DialogContent className="max-w-xl">
                    <DialogHeader>
                        <DialogTitle>
                            {outcome
                                ? t("sessions.compromised.doneTitle")
                                : t("sessions.compromised.title")}
                        </DialogTitle>
                        <DialogDescription>
                            {outcome
                                ? t("sessions.compromised.doneIntro")
                                : t("sessions.compromised.pick")}
                        </DialogDescription>
                    </DialogHeader>

                    {outcome ? (
                        <div className="flex flex-col gap-4">
                            <ul
                                className={cn(
                                    settingType.body,
                                    "flex list-disc flex-col gap-1 ps-5"
                                )}
                            >
                                <li>
                                    {t("sessions.compromised.result.signedOut", {
                                        count: outcome.signedOut
                                    })}
                                </li>
                                {outcome.blocked ? (
                                    <li>{t("sessions.compromised.result.blocked")}</li>
                                ) : null}
                                <li>
                                    {t("sessions.compromised.result.trusted", {
                                        count: outcome.trustedForgotten
                                    })}
                                </li>
                                <li>
                                    {t("sessions.compromised.result.passkeys", {
                                        count: outcome.passkeysRemoved
                                    })}
                                </li>
                                {outcome.passkeysKept > 0 ? (
                                    <li>
                                        {t("sessions.compromised.result.passkeysKept", {
                                            count: outcome.passkeysKept
                                        })}
                                    </li>
                                ) : null}
                                <li>
                                    {t("sessions.compromised.result.sealed", {
                                        count: outcome.sealedRetired
                                    })}
                                </li>
                                <li>
                                    {t("sessions.compromised.result.otherAccounts", {
                                        count: outcome.otherAccounts
                                    })}
                                </li>
                                <li>
                                    {t("sessions.compromised.result.orgsNotified", {
                                        count: outcome.orgsNotified
                                    })}
                                </li>
                            </ul>
                            <p className={cn(settingType.small, "text-muted-foreground")}>
                                {t("sessions.compromised.result.unrecognized")}
                            </p>
                            <CompromiseReview outcome={outcome} />
                            <p className={cn(settingType.body, "text-muted-foreground")}>
                                {t("sessions.compromised.next")}
                            </p>
                            <div className="flex flex-wrap justify-end gap-2">
                                <Button variant="outline" onClick={() => show(false)}>
                                    {t("sessions.compromised.close")}
                                </Button>
                                <Button asChild variant="outline">
                                    <Link href="/account/security">
                                        {t("sessions.compromised.changePassword")}
                                    </Link>
                                </Button>
                                <Button asChild>
                                    <Link href="/account/security#rotate-keys">
                                        {t("sessions.compromised.rotateKeys")}
                                    </Link>
                                </Button>
                            </div>
                        </div>
                    ) : gate.pending ? (
                        // Asked in place, so the proof never opens a second dialog over this one.
                        gate.panel
                    ) : (
                        <div className="flex flex-col gap-4">
                            <div
                                role="radiogroup"
                                aria-label={t("sessions.compromised.pick")}
                                className="flex max-h-64 flex-col gap-1 overflow-y-auto overscroll-contain"
                            >
                                {candidates.map((row) => (
                                    <button
                                        key={row.id}
                                        type="button"
                                        role="radio"
                                        aria-checked={chosen === row.id}
                                        onClick={() => setChosen(row.id)}
                                        className={cn(
                                            "flex min-w-0 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-start",
                                            chosen === row.id
                                                ? "border-danger-edge bg-danger-soft"
                                                : "border-border hover:bg-surface"
                                        )}
                                    >
                                        <span className="flex min-w-0 flex-col">
                                            <span
                                                className="truncate font-medium"
                                                title={row.label}
                                            >
                                                {row.label}
                                            </span>
                                            {row.os ? (
                                                <span
                                                    className={cn(
                                                        settingType.small,
                                                        "truncate text-muted-foreground"
                                                    )}
                                                >
                                                    {row.os}
                                                </span>
                                            ) : null}
                                        </span>
                                        {row.lastSeenAt ? (
                                            <span
                                                className={cn(
                                                    settingType.small,
                                                    "shrink-0 text-muted-foreground"
                                                )}
                                            >
                                                <RelativeTime iso={row.lastSeenAt} />
                                            </span>
                                        ) : null}
                                    </button>
                                ))}
                            </div>

                            <div className={cn(settingType.body, "flex flex-col gap-1")}>
                                <p className="font-medium">{t("sessions.compromised.whatTitle")}</p>
                                <ul className="flex list-disc flex-col gap-1 ps-5 text-muted-foreground">
                                    <li>{t("sessions.compromised.what.signOut")}</li>
                                    <li>{t("sessions.compromised.what.trusted")}</li>
                                    <li>{t("sessions.compromised.what.sealed")}</li>
                                    <li>{t("sessions.compromised.what.reach")}</li>
                                    <li>{t("sessions.compromised.what.limit")}</li>
                                </ul>
                            </div>

                            <label className={cn(settingType.body, "flex items-start gap-2")}>
                                <Checkbox
                                    checked={removePasskeys}
                                    onChange={(event) =>
                                        setRemovePasskeys(event.currentTarget.checked)
                                    }
                                />
                                <span>{t("sessions.compromised.passkeys")}</span>
                            </label>

                            {error ? <p className={settingType.error}>{error}</p> : null}

                            <div className="flex flex-wrap justify-end gap-2">
                                <Button
                                    variant="outline"
                                    disabled={busy}
                                    onClick={() => show(false)}
                                >
                                    {t("sessions.compromised.cancel")}
                                </Button>
                                <Button
                                    variant="danger"
                                    disabled={busy || !candidate}
                                    title={
                                        candidate ? undefined : t("sessions.compromised.pickFirst")
                                    }
                                    onClick={() => void secure()}
                                >
                                    <ShieldAlert className="size-4" />
                                    {t("sessions.compromised.confirm")}
                                </Button>
                            </div>
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </Card>
    );
}

/** What the press listed rather than acted on: each row opens where it is handled. */
function CompromiseReview({ outcome }: { outcome: CompromiseOutcome }) {
    const t = useTranslations("accountSecurity");
    if (
        outcome.orgTokens.length === 0 &&
        outcome.orgSecrets.length === 0 &&
        outcome.shareLinks === 0
    )
        return null;
    const row = "flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1";
    return (
        <div className={cn(settingType.body, "flex flex-col gap-3")}>
            <p className="font-medium">{t("sessions.compromised.review.title")}</p>
            <div className="flex max-h-64 flex-col gap-3 overflow-y-auto overscroll-contain">
                {outcome.orgTokens.length > 0 ? (
                    <div className="flex flex-col gap-1">
                        <p className="text-muted-foreground">
                            {t("sessions.compromised.review.tokens")}
                        </p>
                        <ul className="flex flex-col gap-1">
                            {outcome.orgTokens.map((token) => (
                                <li key={token.id} className={row}>
                                    <span className="flex min-w-0 flex-col">
                                        <span className="truncate font-medium" title={token.name}>
                                            {token.name}{" "}
                                            <span className="font-mono text-muted-foreground">
                                                {token.prefix}
                                            </span>
                                        </span>
                                        <span
                                            className={cn(
                                                settingType.small,
                                                "truncate text-muted-foreground"
                                            )}
                                            title={`${token.projectName} - ${token.orgName}`}
                                        >
                                            {token.projectName} - {token.orgName}
                                        </span>
                                    </span>
                                    <Button asChild size="sm" variant="outline">
                                        <Link
                                            href={`/apps/deploy/${token.projectId}/settings/tokens`}
                                        >
                                            {t("sessions.compromised.review.revoke")}
                                        </Link>
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
                {outcome.orgSecrets.length > 0 ? (
                    <div className="flex flex-col gap-1">
                        <p className="text-muted-foreground">
                            {t("sessions.compromised.review.secrets")}
                        </p>
                        <ul className="flex flex-col gap-1">
                            {outcome.orgSecrets.map((project) => (
                                <li key={project.projectId} className={row}>
                                    <span className="flex min-w-0 flex-col">
                                        <span
                                            className="truncate font-medium"
                                            title={project.projectName}
                                        >
                                            {project.projectName}
                                        </span>
                                        <span
                                            className={cn(
                                                settingType.small,
                                                "truncate text-muted-foreground"
                                            )}
                                            title={project.orgName}
                                        >
                                            {project.orgName} -{" "}
                                            {t("sessions.compromised.review.secretCount", {
                                                count: project.count
                                            })}
                                        </span>
                                    </span>
                                    <Button asChild size="sm" variant="outline">
                                        <Link href={`/apps/deploy/${project.projectId}`}>
                                            {t("sessions.compromised.review.rotate")}
                                        </Link>
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
                {outcome.shareLinks > 0 ? (
                    <div className={row}>
                        <p className="min-w-0 text-muted-foreground">
                            {t("sessions.compromised.review.shareLinks", {
                                count: outcome.shareLinks
                            })}
                        </p>
                        <Button asChild size="sm" variant="outline">
                            <Link href="/drive/shared-links">
                                {t("sessions.compromised.review.openLinks")}
                            </Link>
                        </Button>
                    </div>
                ) : null}
            </div>
        </div>
    );
}
