"use client";

/**
 * Dashboard shell for an installed app: lifecycle controls, an app-specific panel
 * keyed by the catalog id, and the runtime log (reusing Deploy's log endpoint and
 * the shared LogViewer). Apps with an adapted panel lead with it and keep the raw
 * log as a collapsible secondary section, so opening the app is not just a wall of
 * logs; apps without one show the log directly.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { Permission } from "@polaris/core";
import type { AppSlot } from "@/lib/app-extensions/types";
import { useRuntimeLog } from "./use-runtime-log";
import { RedeployNote } from "./redeploy-note";
import { AppSlotView } from "@/components/app-extensions/installed-client";
import { LogViewer } from "@/components/log-viewer";
import { appName } from "@/lib/apps/app-words";
import { useNavLabel } from "@/components/i18n/use-nav-label";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { gameForCatalogId, isGameServersApp } from "@/lib/apps/games-catalog";
import { findApp } from "@/lib/apps/catalog";
import { DEPLOYABLE_APPS_PATH, POLARIS_APPS_PATH, storeScope } from "@/lib/apps/marketplace-store";
import type { InstalledAppDetail, InstalledAppSetting } from "@/lib/apps/install-service";
import {
    Badge,
    Button,
    Card,
    CardBody,
    PageHeader,
    cn,
    useOptimisticValue,
    useToast
} from "@polaris/ui";
import {
    ArrowLeft,
    ChevronDown,
    ChevronRight,
    CopyPlus,
    Loader2,
    Play,
    RefreshCw,
    Square,
    Trash2
} from "lucide-react";
import { redeployInstalledAppAction, setInstalledAppRunningAction } from "./actions";
import { PolarHere } from "@/components/polar/polar-here";
import { TransferButton } from "@/components/transfer/transfer-button";
import { UninstallDialog } from "@/app/(app)/apps/marketplace/uninstall-dialog";

/** The statuses the shell has words for; anything else is shown as it came. */
const STATUSES = new Set(["installing", "running", "stopped", "failed"]);

/**
 * The adapted dashboard an app brings with it. Core's own apps are named here by
 * catalog id; an installable app's panel arrives as a slot it built on the
 * server and is drawn by its own component. An app without either falls back to
 * the shell's own lifecycle controls and runtime log, which is what the shell
 * renders around this either way.
 */
function adaptedPanelFor(
    app: InstalledAppDetail,
    settings: InstalledAppSetting[],
    running: boolean,
    slot: AppSlot | null,
    /** What the viewer holds on THIS app, so a panel offers only what its actions
     *  would accept. */
    held: readonly Permission[],
    /** Handed to a panel that polls, so what it learns reaches the header. */
    onStatus: (label: string | null, tone?: "danger") => void
) {
    return slot ? (
        <AppSlotView slot={slot} host={{ app, settings, running, held, onStatus }} />
    ) : null;
}

export function InstalledAppDashboard({
    app,
    settings,
    slot = null,
    held = [],
    canManage = true,
    canRemove = true,
    canTransfer = false,
    duplicate = null
}: {
    app: InstalledAppDetail;
    /** What the app was deployed with, for a panel that edits its settings. */
    settings: InstalledAppSetting[];
    /** What an installable app draws for this install, built on the server.
     *  Null for anything no app draws a panel for. */
    slot?: AppSlot | null;
    /** What the viewer holds on this app, resolved on the server. Cosmetic here -
     *  every action behind these controls asks again. */
    held?: readonly Permission[];
    /** Whether they may start, stop and redeploy it. */
    canManage?: boolean;
    /** Whether they may remove it. The owner's, and an administrator's. */
    canRemove?: boolean;
    /** Whether they may hand it to another shelf; the server's own answer. */
    canTransfer?: boolean;
    /** Whether they may duplicate it - a game server only - and why not. Null
     *  hides the action. */
    duplicate?:
        | { readonly allowed: true }
        | { readonly allowed: false; readonly reason: "cannot-create" | "not-owner" }
        | null;
}) {
    const t = useTranslations("installed");
    const words = useTranslations("catalog");
    const navLabel = useNavLabel();
    const router = useRouter();
    const toast = useToast();
    const [confirmingUninstall, setConfirmingUninstall] = useState(false);
    // What the app's own panel has found out, when it has one that polls. The
    // header knows only what Polaris intends, which is not the same thing and
    // read as a contradiction when the container had gone down underneath it.
    const [liveStatus, setLiveStatus] = useState<string | null>(null);
    // Said by the panel rather than read off the word, which is in the reader's
    // language. "Not running" is still recognized from a panel built before the
    // tone was passed.
    const [liveDanger, setLiveDanger] = useState(false);
    const reportStatus = useCallback((label: string | null, tone?: "danger") => {
        setLiveStatus(label);
        setLiveDanger(tone === "danger" || label === "Not running");
    }, []);

    const running = app.applicationStatus === "running";
    const applicationId = app.applicationId;
    // Apps with an adapted panel lead with it and fold the raw log away by default.
    const adaptedPanel = adaptedPanelFor(app, settings, running, slot, held, reportStatus);
    const [showLogs, setShowLogs] = useState(adaptedPanel === null);
    const { log, refresh: loadLog } = useRuntimeLog(applicationId, running && showLogs);
    // Back goes where this app is listed, which for anything belonging to a game -
    // a server or the manager that creates them - is the Game servers page rather
    // than the marketplace it was installed from.
    const isGame = gameForCatalogId(app.catalogId) !== undefined || isGameServersApp(app.catalogId);
    const manifest = findApp(app.catalogId);
    const polarisApp = manifest !== undefined && storeScope(manifest) === "polaris";
    const backHref = isGame
        ? "/game-servers"
        : polarisApp
          ? POLARIS_APPS_PATH
          : DEPLOYABLE_APPS_PATH;
    // i18n-ignore: the rail's own labels, translated by navLabel where drawn
    const backLabel = navLabel(
        isGame ? "Game servers" : polarisApp ? "Polaris apps" : "Marketplace"
    );

    // Start and Stop show at once: the button flips and the badge says Starting
    // or Stopping while the request runs, and a refusal puts both back and says
    // why. Nothing else on the page is held for it - a stop can take seconds, and
    // a header that sat disabled for them read as a page that stopped responding.
    const [wantRunning, setRunning, powering] = useOptimisticValue(
        running,
        (next: boolean) => setInstalledAppRunningAction(app.id, next),
        { failure: t("errors.update"), onSaved: () => router.refresh() }
    );
    const [redeploying, setRedeploying] = useState(false);
    const busy = powering || redeploying;
    // What the header says while one of its own actions is on its way, before
    // anything the panel or the record has to say.
    const transition = redeploying
        ? t("status.redeploying")
        : powering
          ? t(wantRunning ? "status.starting" : "status.stopping")
          : null;

    function redeploy(): void {
        setRedeploying(true);
        void redeployInstalledAppAction(app.id)
            .catch(() => ({ error: t("errors.redeploy") }))
            .then((result) => {
                setRedeploying(false);
                if (result.error) {
                    toast.show({ title: app.name, body: result.error });
                    return;
                }
                router.refresh();
            });
    }

    return (
        <div className="flex flex-col gap-4">
            <Link
                data-swipe-back
                href={backHref}
                className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
                <ArrowLeft className="size-4" /> {backLabel}
            </Link>

            <PageHeader
                title={app.name}
                description={[
                    appName(words, app.catalogId, app.catalogName, navLabel),
                    app.serverName
                ]
                    .filter(Boolean)
                    .join(" - ")}
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <Badge
                            className={cn(
                                transition === null &&
                                    (app.applicationStatus === "failed" || liveDanger) &&
                                    "border-danger-edge text-danger",
                                transition === null &&
                                    running &&
                                    !liveDanger &&
                                    "border-success-edge text-success"
                            )}
                        >
                            {transition ??
                                liveStatus ??
                                (app.applicationStatus
                                    ? STATUSES.has(app.applicationStatus)
                                        ? t(
                                              `status.${app.applicationStatus as "installing" | "running" | "stopped" | "failed"}`
                                          )
                                        : app.applicationStatus
                                    : "-")}
                        </Badge>
                        <PolarHere
                            about={{
                                kind: gameForCatalogId(app.catalogId)
                                    ? "game server"
                                    : "installed app",
                                id: app.id,
                                name: app.name
                            }}
                            canManage={canManage}
                        />
                        {canManage && (
                            <>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => setRunning(!wantRunning)}
                                    disabled={busy || !applicationId}
                                >
                                    {powering ? (
                                        <Loader2 className="size-4 animate-spin" />
                                    ) : wantRunning ? (
                                        <Square className="size-4" />
                                    ) : (
                                        <Play className="size-4" />
                                    )}
                                    {wantRunning ? t("stop") : t("start")}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={redeploy}
                                    disabled={busy || !applicationId}
                                >
                                    {redeploying ? (
                                        <Loader2 className="size-4 animate-spin" />
                                    ) : (
                                        <RefreshCw className="size-4" />
                                    )}{" "}
                                    {t("redeploy")}
                                </Button>
                            </>
                        )}
                        {duplicate &&
                            (duplicate.allowed ? (
                                <Button asChild size="sm" variant="secondary">
                                    <Link
                                        href={`/game-servers?duplicate=${encodeURIComponent(app.id)}`}
                                    >
                                        <CopyPlus className="size-4" /> {t("duplicate")}
                                    </Link>
                                </Button>
                            ) : (
                                // Focusable and titled rather than `disabled`: a
                                // disabled button takes no hover or focus, and the
                                // reason would be unreachable.
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    aria-disabled="true"
                                    className="cursor-not-allowed opacity-50"
                                    title={t(
                                        duplicate.reason === "cannot-create"
                                            ? "duplicateCannotCreate"
                                            : "duplicateNotOwner"
                                    )}
                                    onClick={(event) => event.preventDefault()}
                                >
                                    <CopyPlus className="size-4" /> {t("duplicate")}
                                </Button>
                            ))}
                        {canTransfer && (
                            <TransferButton kind="app" id={app.id} name={app.name} size="sm" />
                        )}
                        {canRemove && (
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setConfirmingUninstall(true)}
                                disabled={busy}
                            >
                                <Trash2 className="size-4" /> {t("uninstall")}
                            </Button>
                        )}
                    </div>
                }
            />

            {canManage && <RedeployNote installId={app.id} applicationId={applicationId} />}

            {adaptedPanel}

            <Card>
                <CardBody className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                            type="button"
                            onClick={() => setShowLogs((value) => !value)}
                            className="flex items-center gap-1 text-sm font-medium hover:text-foreground"
                        >
                            {showLogs ? (
                                <ChevronDown className="size-4" />
                            ) : (
                                <ChevronRight className="size-4" />
                            )}
                            {t("runtimeLogs")}
                        </button>
                        {showLogs && (
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => void loadLog()}
                                disabled={!applicationId}
                            >
                                <RefreshCw className="size-4" /> {t("refresh")}
                            </Button>
                        )}
                    </div>
                    {showLogs && (
                        <LogViewer
                            log={log}
                            name={app.name}
                            searchable
                            emptyText={running ? t("waitingOutput") : t("notRunning")}
                            className="h-80"
                        />
                    )}
                </CardBody>
            </Card>

            {confirmingUninstall && (
                <UninstallDialog
                    install={app}
                    onClose={() => setConfirmingUninstall(false)}
                    onDone={() => router.push(backHref)}
                />
            )}
        </div>
    );
}
