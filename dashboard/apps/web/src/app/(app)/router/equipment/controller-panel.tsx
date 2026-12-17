"use client";

/**
 * The UniFi controller Polaris runs: a card while it starts and while its
 * first-run setup waits on the operator, gone once the controller is on the
 * equipment list. Polaris finishes the setup itself; only when it cannot does
 * this card say why and carry the link, the steps and the credentials to type,
 * moving on by itself the moment they sign in.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { useEffect, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { ExternalLink, Loader2, Wifi } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ControllerView } from "@/lib/router/equipment/controller-service";

/** How often the card looks again while the controller is on its way. */
const POLL_MS = 5_000;

/** The controller's own screens, as the operator's browser reaches them. */
export function controllerLink(view: Pick<ControllerView, "lanAddress" | "port">): string {
    const host = view.lanAddress ?? (typeof window === "undefined" ? "" : window.location.hostname);
    return `https://${host}:${view.port}/`;
}

export function ControllerPanel({
    view,
    onView
}: {
    view: ControllerView;
    onView: (view: ControllerView) => void;
}) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const waiting = view.phase === "starting" || view.phase === "setup";

    useEffect(() => {
        if (!waiting) return;
        const timer = setInterval(() => {
            if (document.visibilityState !== "visible") return;
            void actions
                .controllerViewAction()
                .then((answer) => {
                    if (answer.error === undefined) onView(answer.view);
                })
                .catch(() => undefined);
        }, POLL_MS);
        return () => clearInterval(timer);
    }, [waiting, onView]);

    async function cancel() {
        const yes = await confirm({
            title: t("equipment.controller.cancelTitle"),
            description: t("equipment.controller.cancelBody"),
            confirmLabel: t("equipment.controller.cancel"),
            danger: true
        });
        if (!yes) return;
        setBusy(true);
        const answer = await actions
            .stopControllerAction()
            .catch(() => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) setError(answer.error);
        else
            onView({
                ...view,
                phase: "off",
                failure: null,
                password: null,
                equipmentId: null,
                setupFailure: null
            });
    }

    async function retry() {
        setBusy(true);
        setError(null);
        const answer = await actions
            .startControllerAction()
            .catch(() => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) setError(answer.error);
        else onView(answer.view);
    }

    if (view.phase === "off" || view.phase === "ready") return null;
    return (
        <ui.Card>
            <ui.CardHeader className="flex min-w-0 flex-row flex-wrap items-center gap-2">
                <Wifi className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <ui.CardTitle className="min-w-0 truncate">
                    {t("equipment.controller.title")}
                </ui.CardTitle>
                <ui.Badge variant={view.phase === "failed" ? "danger" : "warning"}>
                    {t(`equipment.controller.phases.${view.phase}`)}
                </ui.Badge>
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-3" aria-live="polite">
                {view.phase === "starting" && !view.setupFailure ? (
                    <p className="flex min-w-0 items-start gap-2 text-sm text-muted-foreground">
                        <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden />
                        <span className="min-w-0">{t("equipment.controller.startingBody")}</span>
                    </p>
                ) : null}
                {view.phase === "setup" || view.setupFailure === "unreachable" ? (
                    <SetupSteps view={view} />
                ) : null}
                {view.phase === "failed" ? (
                    <p role="alert" className="text-sm text-danger">
                        {t(`equipment.errors.${view.failure ?? "unexpected"}`)}
                    </p>
                ) : null}
                {error ? (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                ) : null}
                <div className="flex min-w-0 flex-wrap gap-2">
                    {view.phase === "failed" ? (
                        <ui.Button
                            size="sm"
                            aria-disabled={busy}
                            onClick={() => !busy && void retry()}
                        >
                            {t("equipment.controller.retry")}
                        </ui.Button>
                    ) : null}
                    <ui.Button
                        size="sm"
                        variant="outline"
                        aria-disabled={busy}
                        onClick={() => !busy && void cancel()}
                    >
                        {view.phase === "failed"
                            ? t("equipment.controller.dismiss")
                            : t("equipment.controller.cancel")}
                    </ui.Button>
                </div>
            </ui.CardBody>
            {confirmElement}
        </ui.Card>
    );
}

function SetupSteps({ view }: { view: ControllerView }) {
    const t = useTranslations("router");
    const link = controllerLink(view);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            {view.setupFailure ? (
                <p role="alert" className="text-sm text-danger">
                    {t(`equipment.controller.setupFailed.${view.setupFailure}`, {
                        address: view.dialed ?? ""
                    })}
                </p>
            ) : null}
            {view.setupFailure === "signIn" || view.setupFailure === "unreachable" ? (
                // The controller has an administrator already: its first-run page
                // is gone, and Polaris writes its own account instead.
                <p className="flex min-w-0 items-start gap-2 text-xs text-muted-foreground">
                    <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin" aria-hidden />
                    <span className="min-w-0">{t("equipment.controller.watching")}</span>
                </p>
            ) : (
                <ManualSteps view={view} link={link} />
            )}
        </div>
    );
}

function ManualSteps({ view, link }: { view: ControllerView; link: string }) {
    const t = useTranslations("router");
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <p className="text-sm">{t("equipment.controller.setupIntro")}</p>
            <ol className="flex min-w-0 list-decimal flex-col gap-2 ps-5 text-sm">
                <li>
                    <span>{t("equipment.controller.stepOpen")} </span>
                    <a
                        href={link}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex max-w-full items-center gap-1 break-all font-mono text-primary underline"
                    >
                        {link}
                        <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                    </a>
                    <span className="block text-xs text-muted-foreground">
                        {t("equipment.controller.stepCertificate")}
                    </span>
                </li>
                <li>{t("equipment.controller.stepName")}</li>
                <li>{t("equipment.controller.stepLocal")}</li>
                <li>
                    {t("equipment.controller.stepAccount")}
                    <dl className="mt-1 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
                        <dt className="text-xs text-muted-foreground">{t("equipment.username")}</dt>
                        <dd className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-mono" title={view.username ?? undefined}>
                                {view.username}
                            </span>
                            {view.username ? (
                                <ui.CopyButton
                                    value={view.username}
                                    label={t("equipment.username")}
                                />
                            ) : null}
                        </dd>
                        <dt className="text-xs text-muted-foreground">{t("equipment.password")}</dt>
                        <dd className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-mono" title={view.password ?? undefined}>
                                {view.password}
                            </span>
                            {view.password ? (
                                <ui.CopyButton
                                    value={view.password}
                                    label={t("equipment.password")}
                                />
                            ) : null}
                        </dd>
                    </dl>
                </li>
                <li>{t("equipment.controller.stepDevices")}</li>
            </ol>
            <p className="flex min-w-0 items-start gap-2 text-xs text-muted-foreground">
                <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin" aria-hidden />
                <span className="min-w-0">{t("equipment.controller.watching")}</span>
            </p>
        </div>
    );
}
