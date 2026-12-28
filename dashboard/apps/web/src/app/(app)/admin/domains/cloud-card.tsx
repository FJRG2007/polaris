"use client";

/**
 * Polaris Cloud: a free `<name>.onpolaris.app` address that follows this server's
 * public address, with its own certificate. Off until an admin links it.
 *
 * Linking opens the approval page in the admin's account. While the request waits,
 * this card asks the service every few seconds whether it was approved and finishes
 * by itself, from any address (RFC 8628 device-flow polling). Typing the code the
 * page shows stays as a fallback, and is the only way on a service too old to poll. Once linked, the card shows the address, what it
 * points at, the certificate and - with the Game servers app installed - the game
 * servers published under it, all from what the scheduled pass last saw - the
 * screen never waits on the service.
 */

import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as actions from "./cloud-actions";
import { runAction } from "@/lib/run-action";
import { useSearchParams } from "next/navigation";
import { PageSection } from "@/components/page-section";
import { RelativeTime } from "@/components/relative-time";
import type { CloudView } from "@/lib/polaris-cloud/service";
import { useLiveResource } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    cn,
    ConfirmDeleteDialog,
    CopyButton,
    settingType,
    Skeleton,
    CodeInput
} from "@polaris/ui";

const STATUS_URL = "/api/admin/cloud";
const POLL_MS = 5_000;
const SETTLED_POLL_MS = 60_000;
/** The shortest wait between two approval checks; the service can ask for longer. */
const LINK_POLL_MS = 3_000;
/** Where the approval comes back to on this page. */
export const CLOUD_SECTION_ID = "polaris-cloud";

type Outcome = "linked" | "denied" | "failed" | "unassigned";
const OUTCOMES: readonly Outcome[] = ["linked", "denied", "failed", "unassigned"];

export function CloudCard() {
    const t = useTranslations("admin");
    const params = useSearchParams();
    const returned = params.get("cloud");
    const outcome = OUTCOMES.find((value) => value === returned) ?? null;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [code, setCode] = useState("");
    const [confirm, setConfirm] = useState(false);
    const [eager, setEager] = useState(false);
    // Off once the service turns out not to answer the check: the code is the way then.
    const [auto, setAuto] = useState(true);
    const [showCode, setShowCode] = useState(false);
    const live = useLiveResource<CloudView>({
        url: STATUS_URL,
        cacheKey: "admin.polaris-cloud",
        intervalMs: eager ? POLL_MS : SETTLED_POLL_MS,
        select: (body) => body as CloudView
    });
    const view = live.data;
    // Faster while something is moving: a link waiting, or a linked instance that
    // has not finished its first heartbeat or certificate.
    const moving = view
        ? view.state === "pending" ||
          (view.state === "linked" && (!view.lastHeartbeatAt || !view.certificate.expiresAt))
        : false;
    if (moving !== eager) setEager(moving);
    const replaceRef = useRef(live.replace);
    replaceRef.current = live.replace;
    const waitingUntil = view?.state === "pending" && view.pending ? view.pending.expiresAt : null;

    // Ask whether the link was approved: every few seconds while it waits, never
    // while the tab is hidden, and never past the request's expiry.
    useEffect(() => {
        if (!waitingUntil || !auto) return;
        const expires = Date.parse(waitingUntil);
        let stopped = false;
        let parked = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const schedule = (seconds: number) => {
            if (stopped || Date.now() >= expires) return;
            timer = setTimeout(() => void check(), Math.max(LINK_POLL_MS, seconds * 1000));
        };
        const check = async () => {
            timer = undefined;
            if (stopped || Date.now() >= expires) return;
            if (document.visibilityState === "hidden") {
                parked = true;
                return;
            }
            let result: actions.CloudPollResult | null = null;
            try {
                result = await actions.pollCloudLinkAction();
            } catch {
                result = null;
            }
            if (stopped) return;
            if (result?.view) replaceRef.current(result.view);
            const poll = result?.poll;
            if (!poll) return schedule(LINK_POLL_MS / 1000);
            if (poll.state === "pending") return schedule(poll.intervalSeconds);
            if (poll.state === "unsupported") {
                setAuto(false);
                setShowCode(true);
                return;
            }
            if (poll.state === "closed" && result?.error) setError(result.error);
        };
        const onVisible = () => {
            if (document.visibilityState !== "visible" || !parked || stopped) return;
            parked = false;
            void check();
        };
        document.addEventListener("visibilitychange", onVisible);
        schedule(LINK_POLL_MS / 1000);
        return () => {
            stopped = true;
            if (timer) clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [waitingUntil, auto]);

    async function run(
        call: () => Promise<actions.CloudResult>
    ): Promise<actions.CloudResult | null> {
        setBusy(true);
        setError("");
        const result = await runAction(call, setError);
        setBusy(false);
        if (result?.error) setError(result.error);
        if (result?.view) live.replace(result.view);
        return result;
    }

    async function link() {
        const result = await run(() =>
            actions.startCloudLinkAction({ origin: window.location.origin })
        );
        if (!result?.authorizeUrl || !result.view?.pending) return;
        // Coming back by itself: the same tab goes there and returns here.
        if (result.view.pending.redirect) window.location.assign(result.authorizeUrl);
        else window.open(result.authorizeUrl, "_blank", "noopener,noreferrer");
    }

    async function finish() {
        const result = await run(() => actions.completeCloudLinkAction({ code }));
        if (result && !result.error) setCode("");
    }

    const codeReady = code.replace(/[^a-z0-9]/gi, "").length === 12;

    return (
        <PageSection
            id={CLOUD_SECTION_ID}
            title={t("domains.cloud.title")}
            description={t("domains.cloud.description")}
        >
            {!view ? (
                <div className="flex flex-col gap-2">
                    <Skeleton className="h-4 w-56" />
                    <Skeleton className="h-8 w-40" />
                </div>
            ) : (
                <div className={cn(settingType.body, "flex flex-col gap-4")}>
                    {outcome && view.state !== "pending" ? (
                        <p
                            role="status"
                            className={outcome === "linked" ? "text-success" : settingType.error}
                        >
                            {outcome === "unassigned"
                                ? t("domains.cloud.noAssignedName")
                                : t(`domains.cloud.returned.${outcome}`)}
                        </p>
                    ) : null}

                    {view.state === "unlinked" || view.state === "revoked" ? (
                        <div className="flex flex-col gap-3">
                            {view.state === "revoked" ? (
                                <Notice>{t("domains.cloud.revoked")}</Notice>
                            ) : null}
                            <p className={settingType.hint}>{t("domains.cloud.unlinkedHint")}</p>
                            <div className="flex flex-wrap gap-2">
                                <Button size="sm" disabled={busy} onClick={() => void link()}>
                                    {busy
                                        ? t("domains.cloud.linking")
                                        : view.state === "revoked"
                                          ? t("domains.cloud.linkAgain")
                                          : t("domains.cloud.link")}
                                </Button>
                                {view.state === "revoked" ? (
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={() => void run(() => actions.unlinkCloudAction())}
                                    >
                                        {busy && <Loader2 className="size-4 animate-spin" />}
                                        {t("domains.cloud.forget")}
                                    </Button>
                                ) : null}
                            </div>
                        </div>
                    ) : null}

                    {view.state === "pending" && view.pending ? (
                        <div className="flex flex-col gap-3">
                            <p className={settingType.hint}>
                                {auto
                                    ? t("domains.cloud.pendingAuto")
                                    : t("domains.cloud.pendingPaste")}{" "}
                                <RelativeTime iso={view.pending.expiresAt} />
                            </p>
                            {auto ? (
                                <p role="status" className="text-muted-foreground">
                                    {t("domains.cloud.waiting")}
                                </p>
                            ) : null}
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                                <a
                                    href={view.pending.authorizeUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary hover:underline"
                                >
                                    {t("domains.cloud.openApproval")}
                                </a>
                                {!showCode ? (
                                    <button
                                        type="button"
                                        className="text-primary hover:underline"
                                        aria-expanded={false}
                                        onClick={() => setShowCode(true)}
                                    >
                                        {t("domains.cloud.haveCode")}
                                    </button>
                                ) : null}
                                {!showCode ? (
                                    <Button
                                        size="sm"
                                        type="button"
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={() =>
                                            void run(() => actions.cancelCloudLinkAction())
                                        }
                                    >
                                        {t("domains.cloud.cancel")}
                                    </Button>
                                ) : null}
                            </div>
                            {showCode ? (
                                <form
                                    className="flex flex-wrap items-end gap-2"
                                    onSubmit={(event) => {
                                        event.preventDefault();
                                        if (codeReady && !busy) void finish();
                                    }}
                                >
                                    <label className="flex w-full max-w-md min-w-0 flex-col gap-1">
                                        <span className={settingType.title}>
                                            {t("domains.cloud.codeLabel")} *
                                        </span>
                                        <CodeInput
                                            autoSubmit
                                            length={12}
                                            alphabet="alphanumeric"
                                            group={4}
                                            aria-label={t("domains.cloud.codeLabel")}
                                            value={code}
                                            onValueChange={setCode}
                                        />
                                    </label>
                                    <Button
                                        size="sm"
                                        type="submit"
                                        disabled={busy}
                                        aria-disabled={!codeReady}
                                        title={!codeReady ? t("domains.cloud.codeHint") : undefined}
                                    >
                                        {t("domains.cloud.finish")}
                                    </Button>
                                    <Button
                                        size="sm"
                                        type="button"
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={() =>
                                            void run(() => actions.cancelCloudLinkAction())
                                        }
                                    >
                                        {t("domains.cloud.cancel")}
                                    </Button>
                                </form>
                            ) : null}
                        </div>
                    ) : null}

                    {view.state === "linked" && view.hostname ? (
                        <Linked
                            view={view}
                            busy={busy}
                            onRefresh={() => void run(() => actions.refreshCloudAction())}
                            onUnlink={() => setConfirm(true)}
                        />
                    ) : null}

                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                </div>
            )}
            <ConfirmDeleteDialog
                open={confirm}
                onOpenChange={setConfirm}
                name={view?.hostname ?? "Polaris Cloud"}
                kind={t("domains.cloud.title")}
                title={t("domains.cloud.unlinkTitle")}
                description={t("domains.cloud.unlinkBody")}
                confirmLabel={t("domains.cloud.unlink")}
                pending={busy}
                onConfirm={async () => {
                    const result = await run(() => actions.unlinkCloudAction());
                    if (result && !result.error) setConfirm(false);
                }}
            />
        </PageSection>
    );
}

function Linked(props: {
    view: CloudView;
    busy: boolean;
    onRefresh: () => void;
    onUnlink: () => void;
}) {
    const t = useTranslations("admin");
    const { view } = props;
    const url = `https://${view.hostname}`;
    const state = view.suspended
        ? "suspended"
        : view.error
          ? "problem"
          : view.published
            ? "active"
            : "starting";
    const tone =
        state === "active" ? "text-success" : state === "starting" ? "text-warning" : "text-danger";
    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
                <span className={settingType.hint}>{t("domains.cloud.address")}</span>
                <div className="flex min-w-0 items-center gap-2">
                    <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-w-0 truncate font-mono text-primary hover:underline"
                        title={url}
                    >
                        {url}
                    </a>
                    <CopyButton value={url} />
                </div>
                <span className={settingType.hint}>
                    {t("domains.cloud.appsHint", { host: view.hostname ?? "" })}
                </span>
            </div>

            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
                <dt className="text-muted-foreground">{t("domains.cloud.now")}</dt>
                <dd className={`min-w-0 truncate ${tone}`}>{t(`domains.cloud.states.${state}`)}</dd>
                <dt className="text-muted-foreground">{t("domains.cloud.pointsAt")}</dt>
                <dd
                    className="min-w-0 truncate font-mono"
                    title={[view.addresses.ipv4, view.addresses.ipv6].filter(Boolean).join(", ")}
                >
                    {[view.addresses.ipv4, view.addresses.ipv6].filter(Boolean).join(", ") ||
                        t("domains.cloud.noAddress")}
                </dd>
                <dt className="text-muted-foreground">{t("domains.cloud.lastSeen")}</dt>
                <dd className="min-w-0 truncate">
                    {view.lastHeartbeatAt ? (
                        <RelativeTime iso={view.lastHeartbeatAt} />
                    ) : (
                        t("domains.cloud.never")
                    )}
                </dd>
                <dt className="text-muted-foreground">{t("domains.cloud.certificate")}</dt>
                <dd className="min-w-0 truncate">
                    {view.certificate.expiresAt ? (
                        <>
                            {t("domains.cloud.certValid")}{" "}
                            <RelativeTime iso={view.certificate.expiresAt} />
                        </>
                    ) : view.certificate.error ? (
                        <span className="text-danger">{t("domains.cloud.certFailed")}</span>
                    ) : (
                        t("domains.cloud.certPending")
                    )}
                </dd>
                {view.plan ? (
                    <>
                        <dt className="text-muted-foreground">{t("domains.cloud.plan")}</dt>
                        <dd className="min-w-0 truncate" title={view.plan}>
                            {view.plan}
                        </dd>
                    </>
                ) : null}
            </dl>

            {view.suspended ? (
                <Notice>{t("domains.cloud.suspended", { reason: view.suspended })}</Notice>
            ) : null}
            {view.error && !view.suspended ? <Notice>{view.error.message}</Notice> : null}
            {view.certificate.error ? (
                <Notice>
                    {t("domains.cloud.certError", { reason: view.certificate.error.message })}
                    {view.certificate.retryAt ? (
                        <>
                            {" "}
                            {t("domains.cloud.retry")}{" "}
                            <RelativeTime iso={view.certificate.retryAt} />
                        </>
                    ) : null}
                </Notice>
            ) : null}
            {view.warnings.map((warning) => (
                <Notice key={warning.code}>{warning.message}</Notice>
            ))}

            {view.gamesApp ? (
                <div className="flex flex-col gap-2">
                    <div>
                        <h3 className="font-medium">{t("domains.cloud.gamesTitle")}</h3>
                        <p className={settingType.hint}>{t("domains.cloud.gamesHint")}</p>
                    </div>
                    {view.games.length === 0 ? (
                        <p className={settingType.hint}>{t("domains.cloud.gamesEmpty")}</p>
                    ) : (
                        <ul className="flex flex-col gap-1">
                            {view.games.map((game) => {
                                const address =
                                    game.hostname ?? `${game.label}.mc.${view.hostname}`;
                                return (
                                    <li
                                        key={game.label}
                                        className="flex min-w-0 items-center gap-2"
                                    >
                                        <span
                                            className="min-w-0 truncate font-mono"
                                            title={address}
                                        >
                                            {address}
                                        </span>
                                        <CopyButton value={address} />
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    {view.gamesError ? <Notice>{view.gamesError.message}</Notice> : null}
                </div>
            ) : null}

            <div className="flex flex-wrap gap-2">
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={props.busy}
                    onClick={props.onRefresh}
                >
                    {t("domains.cloud.refresh")}
                </Button>
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={props.busy}
                    onClick={props.onUnlink}
                >
                    {t("domains.cloud.unlink")}
                </Button>
            </div>
        </div>
    );
}

function Notice({ children }: { children: React.ReactNode }) {
    return (
        <p
            className={cn(
                settingType.small,
                "break-words rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-muted-foreground"
            )}
        >
            {children}
        </p>
    );
}
