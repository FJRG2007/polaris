"use client";

/**
 * The download button inside the desktop app: the app downloads the file
 * itself, checks it against the release and starts it, and the page shows how
 * far it got - downloading, checking, installing, then installed or what went
 * wrong with a Try again - instead of a guide to a browser's download list.
 *
 * Feature-detected. In a browser, in an app older than `installRelease`, and
 * for a file this computer cannot start (another system's installer, an
 * extension, the Companion module), there is no such method or no match, and
 * the link with the browser's guide is drawn as before. The app checks the link
 * again and answers `unsupported` or `refused` for anything it does not take -
 * a release of another repository, say - and the page then falls back to that
 * same browser download and guide.
 */

import { formatBytes } from "@polaris/core";
import { useTranslations } from "../../i18n";
import { Button, ProgressBar } from "../../index";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { InstallGuideDialog, type InstallGuideContent } from "@polaris/ui/install-guide";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../components/dialog";
import { GUIDE_KEY_ROOT, detectGuideEnv, type GuideBrowser, type GuideItem, type GuideOs } from "@polaris/ui/install-guide-steps";

export type ReleaseInstallStep = "download" | "verify" | "install";

export type ReleaseInstallFailure =
    | "refused"
    | "unsupported"
    | "busy"
    | "offline"
    | "checksum"
    | "disk"
    | "blocked"
    | "cancelled"
    | "install";

export interface ReleaseInstallProgress {
    readonly url: string;
    readonly step: ReleaseInstallStep;
    readonly received?: number;
    readonly total?: number;
}

export type ReleaseInstallResult =
    | { readonly ok: true; readonly outcome: "installed" | "opened"; readonly file: string }
    | { readonly ok: false; readonly reason: ReleaseInstallFailure };

/** The part of the desktop app's bridge this needs (`clients/desktop/src/shared/bridge.ts`). */
export interface DesktopReleaseInstaller {
    readonly platform: string;
    installRelease?(input: { url: string }): Promise<ReleaseInstallResult>;
    onReleaseInstall?(listener: (progress: ReleaseInstallProgress) => void): () => void;
}

/** The files the app starts on each system, by the item they are for. Everything
 *  else keeps the browser's download and guide. */
const RUNNABLE: Readonly<Record<string, Partial<Record<GuideItem, string>>>> = {
    win32: { terminal: ".exe", streamdeck: ".streamdeckplugin" },
    darwin: { terminal: ".dmg", streamdeck: ".streamdeckplugin" },
    linux: { terminal: ".appimage" }
};

/** Whether the app open here can download and start this file itself. */
export function desktopReleaseInstallable(
    bridge: DesktopReleaseInstaller | null,
    item: GuideItem,
    fileName: string
): boolean {
    if (!bridge || typeof bridge.installRelease !== "function") return false;
    const suffix = RUNNABLE[bridge.platform]?.[item];
    return Boolean(suffix && fileName.toLowerCase().endsWith(suffix));
}

/** The desktop app's bridge, when this page runs inside it. */
export function desktopReleaseInstaller(): DesktopReleaseInstaller | null {
    if (typeof window === "undefined") return null;
    return (window as { polarisDesktop?: DesktopReleaseInstaller }).polarisDesktop ?? null;
}

/** The bridge when it installs this file, read after mounting: there is none on
 *  the server, and the first render matches it. */
export function useDesktopReleaseInstaller(item: GuideItem, fileName: string): DesktopReleaseInstaller | null {
    const [bridge, setBridge] = useState<DesktopReleaseInstaller | null>(null);
    useEffect(() => {
        const found = desktopReleaseInstaller();
        setBridge(desktopReleaseInstallable(found, item, fileName) ? found : null);
    }, [item, fileName]);
    return bridge;
}

type Phase =
    | { readonly kind: "idle" }
    | { readonly kind: "running"; readonly step: ReleaseInstallStep; readonly received?: number; readonly total?: number }
    | { readonly kind: "done"; readonly outcome: "installed" | "opened" }
    | { readonly kind: "failed"; readonly reason: ReleaseInstallFailure };

/** The browser's own download of the file, for the fallback. */
function browserDownload(href: string): void {
    const link = document.createElement("a");
    link.href = href;
    link.download = "";
    link.rel = "noreferrer";
    document.body.append(link);
    link.click();
    link.remove();
}

/** What is left to do once the system has the file, by the kind of file. */
function openedKey(fileName: string): string {
    const lower = fileName.toLowerCase();
    if (lower.endsWith(".dmg")) return "auto.opened.diskImage";
    if (lower.endsWith(".appimage")) return "auto.opened.appImage";
    return "items.streamdeck.install";
}

export function DesktopReleaseInstall({
    bridge,
    item,
    href,
    fileName,
    guide,
    variant = "secondary",
    size,
    children
}: {
    bridge: DesktopReleaseInstaller;
    item: GuideItem;
    href: string;
    fileName: string;
    /** The browser's guide, for a file the app turns down. */
    guide: InstallGuideContent;
    variant?: "primary" | "secondary" | "ghost";
    size?: "sm";
    children: ReactNode;
}) {
    const t = useTranslations("account");
    const key = (rest: string) => `${GUIDE_KEY_ROOT}.${rest}`;
    const app = guide.appName;
    const [open, setOpen] = useState(false);
    const [phase, setPhase] = useState<Phase>({ kind: "idle" });
    const [fallback, setFallback] = useState<{ browser: GuideBrowser; os: GuideOs } | null>(null);
    const stop = useRef<(() => void) | null>(null);

    useEffect(() => () => stop.current?.(), []);

    async function install() {
        setOpen(true);
        if (phase.kind === "running") return;
        setPhase({ kind: "running", step: "download" });
        stop.current?.();
        stop.current =
            bridge.onReleaseInstall?.((progress) => {
                if (progress.url !== href) return;
                setPhase({ kind: "running", step: progress.step, received: progress.received, total: progress.total });
            }) ?? null;
        const result = await bridge
            .installRelease?.({ url: href })
            .catch((): ReleaseInstallResult => ({ ok: false, reason: "install" }));
        stop.current?.();
        stop.current = null;
        if (result?.ok) {
            setPhase({ kind: "done", outcome: result.outcome });
            return;
        }
        const reason = result?.reason ?? "unsupported";
        if (reason === "unsupported" || reason === "refused") {
            // Not one the app takes: the browser downloads it, as it would anywhere else.
            setOpen(false);
            setPhase({ kind: "idle" });
            browserDownload(href);
            setFallback(detectGuideEnv());
            return;
        }
        setPhase({ kind: "failed", reason });
    }

    const running = phase.kind === "running" ? phase : null;
    const percent =
        running?.total && running.received !== undefined ? (running.received / running.total) * 100 : null;
    const title =
        phase.kind === "done"
            ? phase.outcome === "installed"
                ? t(key("auto.installed"), { app })
                : t(key("auto.openedTitle"), { app })
            : phase.kind === "failed"
              ? t(key("auto.failed"), { app })
              : t(key("auto.title"), { app });

    return (
        <>
            <Button variant={variant} size={size} title={fileName} onClick={() => void install()}>
                {children}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="w-[calc(100%-2rem)] max-w-md">
                    <DialogHeader className="pe-8">
                        <DialogTitle>{title}</DialogTitle>
                        <DialogDescription className="truncate" title={fileName}>
                            {fileName}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-3" aria-live="polite">
                        {running ? (
                            <>
                                <p className="text-sm text-foreground">
                                    {t(key(`auto.steps.${running.step}`), { app, file: fileName })}
                                </p>
                                <ProgressBar
                                    value={running.step === "download" ? percent : null}
                                    aria-label={t(key(`auto.steps.${running.step}`), { app, file: fileName })}
                                />
                                {running.step === "download" && running.received !== undefined && running.total ? (
                                    <p className="text-xs tabular-nums text-muted-foreground">
                                        {t(key("auto.received"), {
                                            received: formatBytes(running.received),
                                            total: formatBytes(running.total)
                                        })}
                                    </p>
                                ) : null}
                            </>
                        ) : null}
                        {phase.kind === "done" ? (
                            <p className="text-sm text-muted-foreground">
                                {phase.outcome === "installed"
                                    ? t(key(`items.${item}.use`), { app, file: fileName })
                                    : t(key(openedKey(fileName)), { app, file: fileName })}
                            </p>
                        ) : null}
                        {phase.kind === "failed" ? (
                            <>
                                <p className="text-sm text-danger">{t(key(`auto.reasons.${phase.reason}`), { app })}</p>
                                <div className="flex flex-wrap items-center gap-3">
                                    <Button size="sm" onClick={() => void install()}>
                                        {t(key("auto.retry"))}
                                    </Button>
                                    <a className="text-sm underline" href={href} download rel="noreferrer">
                                        {t(key("auto.manual"))}
                                    </a>
                                </div>
                            </>
                        ) : null}
                    </div>
                </DialogContent>
            </Dialog>
            {fallback ? (
                <InstallGuideDialog
                    open
                    onOpenChange={(next) => {
                        if (!next) setFallback(null);
                    }}
                    content={guide}
                    browser={fallback.browser}
                    os={fallback.os}
                />
            ) : null}
        </>
    );
}
