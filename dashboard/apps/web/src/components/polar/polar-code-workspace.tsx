"use client";

/**
 * The workspace beside a Code thread: the session's files, a live preview of
 * the web servers it runs, what it changed, and its terminal - what v0, bolt
 * and OpenHands put next to the chat.
 *
 * Each part is the Agents app's own, read from the same checkout: the changes
 * are `SessionChanges`, the terminal is the one the session page attaches to.
 * The files are read from the running container as the agent has them, saved
 * or not, and a file is read when it is opened, never all of them up front.
 */

import { PausedBanner } from "@/components/polar/machine/paused-banner";
import * as ui from "@polaris/ui";
import { languageForFile } from "@/lib/code-language";
import { CodeSurface } from "@/components/code-surface";
import type { SessionView } from "@/lib/agents/session-service";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useAppUrl } from "@/components/app-url";
import { PhoneFiles } from "@/components/polar/phone/files";
import { PhoneChanges } from "@/components/polar/phone/changes";
import { TOUCH_TARGET, usePhone } from "@/components/use-phone";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCodeTheme } from "@/components/polar/polar-display";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { TerminalPanel } from "@/app/(app)/apps/deploy/terminal-panel";
import * as polls from "@/components/agents/sessions/sessions-polls";
import type { FileAnswer, FilesAnswer } from "@/lib/agents/session-files";
import type { PreviewPortsAnswer } from "@/lib/agents/session-preview";
import type { PickedElement } from "@/lib/agents/preview-picker";
import { usePreviewPicker } from "@/components/preview/use-preview-picker";
import { SessionChanges } from "@/components/agents/sessions/session-changes";
import { SessionTurns } from "@/components/agents/sessions/session-turns";
import { useCheckoutWake } from "@/components/polar/use-checkout-wake";
import { SessionPullTab } from "@/components/agents/sessions/session-pr-tab";
import { SessionArtifacts } from "@/components/agents/sessions/session-artifacts";
import { BrowserPane } from "@/components/polar/polar-code-browser";
import {
    openAgentInterfaceAction,
    startSessionPreviewAction
} from "@/components/agents/sessions/actions";
import {
    Crosshair,
    FileBox,
    ExternalLink,
    FileCode2,
    FolderTree,
    GitCompare,
    GitPullRequest,
    Globe,
    Monitor,
    MousePointer2,
    RefreshCw,
    RotateCw,
    Search,
    Smartphone,
    SquareTerminal,
    Plus,
    Tablet,
    X
} from "lucide-react";
import { useAskedPort } from "@/lib/polar/preview-port";
import { usePolarPane } from "@/components/polar/workbench/pane";
import * as shellTabs from "@/components/polar/shell-tabs";
import { useKeptShells } from "@/components/polar/use-kept-shells";
import { useSessionTerminalLinks } from "@/components/polar/session-terminal-links";
import { previewStartBlock } from "@/lib/agents/session-preview-command";

export type WorkspacePane = Pane;

type Pane = "files" | "artifacts" | "preview" | "browser" | "changes" | "pull" | "terminal";

/** How often the file list is read again while the agent works. */
const FILES_MS = 20_000;
/** How often the session is asked which web servers it runs: a server the
 *  agent just started shows up within this. */
const PORTS_MS = 5_000;

/** The preview's own frame. The page is the agent's, so it never shares
 *  Polaris's origin: no `allow-same-origin`, here or in the response. */
const PREVIEW_FRAME_SANDBOX =
    "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/** How long after the agent's last write the preview reloads: a burst of edits
 *  is one reload, after the last of them. */
const RELOAD_SETTLE_MS = 1_200;

/** The widths the preview can be drawn at, the way browsers' device toolbars
 *  offer them; "full" is the pane's own width. */
const PREVIEW_DEVICES = { phone: 375, tablet: 768, full: null } as const;
type PreviewDevice = keyof typeof PREVIEW_DEVICES;

export function PolarCodeWorkspace({
    open,
    onOpenChange,
    session,
    branch,
    live,
    lastEdit = null,
    lastTool = null,
    requested = null,
    onPick
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    session: SessionView;
    /** The branch to name, empty until the session changed something. */
    branch: string;
    live: boolean;
    /** When the agent last finished writing a file: the preview reloads and
     *  the changes are read again when it moves. */
    lastEdit?: string | null;
    /** When the agent last finished any other tool: the checkout is looked at
     *  then, and a write a shell command made wakes the same two. */
    lastTool?: string | null;
    /** A pane asked for from outside - the composer's "+" menu - which the
     *  workspace shows as though the person had picked its tab. */
    requested?: { readonly pane: Pane; readonly at: number } | null;
    /** Takes an element picked in the preview to the composer; without it
     *  the preview offers no picker. */
    onPick?: (element: PickedElement) => void;
}) {
    const t = useTranslations("polar");
    const theme = useCodeTheme();
    const [pane, setPane] = useState<Pane>("files");
    // Whether the person picked a pane since the workspace opened: until they
    // do, the first web server the session runs brings the preview forward.
    const chosen = useRef(false);
    useEffect(() => {
        if (!open) chosen.current = false;
    }, [open]);
    useEffect(() => {
        if (!requested) return;
        chosen.current = true;
        setPane(requested.pane);
    }, [requested]);
    useEffect(() => {
        if (!open || !live || pane === "preview") return;
        const controller = new AbortController();
        const look = () => {
            if (chosen.current || document.visibilityState !== "visible") return;
            polls
                .sessionPreview(session.id, controller.signal)
                .then((result) => {
                    const answer = result?.answer;
                    if (!chosen.current && answer?.kind === "ports" && answer.open.length > 0)
                        setPane("preview");
                })
                .catch(() => undefined);
        };
        look();
        const timer = window.setInterval(look, PORTS_MS);
        return () => {
            controller.abort();
            window.clearInterval(timer);
        };
    }, [open, live, pane, session.id]);
    return (
        <ui.Dialog open={open} onOpenChange={onOpenChange}>
            <ui.SheetContent data-code-theme={theme} className="sm:w-[min(72rem,calc(100vw-1rem))]">
                <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
                    <ui.DialogHeader className="pe-10">
                        <ui.DialogTitle className="truncate" title={session.title}>
                            {session.title}
                        </ui.DialogTitle>
                        <ui.DialogDescription className="truncate">
                            {session.repoFullName
                                ? branch
                                    ? `${session.repoFullName} - ${branch}`
                                    : session.repoFullName
                                : t("code.pane.noRepo")}
                        </ui.DialogDescription>
                    </ui.DialogHeader>
                    <ui.SegmentedControl
                        className="max-w-full self-start overflow-x-auto [@media(pointer:coarse)]:[&_button]:min-h-11 [@media(pointer:coarse)]:[&_button]:min-w-11"
                        aria-label={t("code.pane.title")}
                        value={pane}
                        onValueChange={(next) => {
                            chosen.current = true;
                            setPane(next);
                        }}
                        options={[
                            {
                                value: "files",
                                label: (
                                    <span className="flex items-center gap-1.5">
                                        <FolderTree className="size-4" />
                                        <span className="max-sm:sr-only">
                                            {t("code.pane.files")}
                                        </span>
                                    </span>
                                )
                            },
                            {
                                value: "artifacts",
                                label: (
                                    <span className="flex items-center gap-1.5">
                                        <FileBox className="size-4" />
                                        <span className="max-sm:sr-only">
                                            {t("code.pane.artifacts")}
                                        </span>
                                    </span>
                                )
                            },
                            {
                                value: "preview",
                                label: (
                                    <span className="flex items-center gap-1.5">
                                        <Globe className="size-4" />
                                        <span className="max-sm:sr-only">
                                            {t("code.pane.preview")}
                                        </span>
                                    </span>
                                )
                            },
                            // A container's own browser; a server's account has none.
                            ...(session.place === "local"
                                ? [
                                      {
                                          value: "browser" as const,
                                          label: (
                                              <span className="flex items-center gap-1.5">
                                                  <MousePointer2 className="size-4" />
                                                  {t("code.pane.browser")}
                                              </span>
                                          )
                                      }
                                  ]
                                : []),
                            {
                                value: "changes",
                                label: (
                                    <span className="flex items-center gap-1.5">
                                        <GitCompare className="size-4" />
                                        <span className="max-sm:sr-only">
                                            {t("code.pane.changes")}
                                        </span>
                                    </span>
                                )
                            },
                            ...(session.repoFullName
                                ? [
                                      {
                                          value: "pull" as const,
                                          label: (
                                              <span className="flex items-center gap-1.5">
                                                  <GitPullRequest className="size-4" />
                                                  <span className="max-sm:sr-only">
                                                      {t("code.pane.pull")}
                                                  </span>
                                              </span>
                                          )
                                      }
                                  ]
                                : []),
                            {
                                value: "terminal",
                                label: (
                                    <span className="flex items-center gap-1.5">
                                        <SquareTerminal className="size-4" />
                                        <span className="max-sm:sr-only">
                                            {t("code.pane.terminal")}
                                        </span>
                                    </span>
                                )
                            }
                        ]}
                    />
                    <div className="min-h-0 flex-1 overflow-hidden">
                        <SessionPane
                            session={session}
                            pane={pane}
                            live={live}
                            active={open}
                            lastEdit={lastEdit}
                            lastTool={lastTool}
                            onPick={onPick}
                        />
                    </div>
                </div>
            </ui.SheetContent>
        </ui.Dialog>
    );
}

/** One of a session's panes on its own: in the sheet, or as a tab. */
export function SessionPane({
    session,
    pane,
    live,
    active,
    lastEdit = null,
    lastTool = null,
    onPick
}: {
    session: SessionView;
    pane: Pane;
    live: boolean;
    /** On screen: a pane behind another reads nothing. */
    active: boolean;
    lastEdit?: string | null;
    lastTool?: string | null;
    onPick?: (element: PickedElement) => void;
}) {
    const t = useTranslations("polar");
    const wake = useCheckoutWake({
        sessionId: session.id,
        active: active && live,
        lastEdit,
        lastTool
    });
    // Bumped after an undo or redo moved the files, so the changes read again.
    const [stepped, setStepped] = useState(0);
    const phone = usePhone();
    const body = phone && pane === "files" ? (
        <PhoneFiles sessionId={session.id} live={live} stamp={wake ?? ""} />
    ) : phone && pane === "changes" ? (
        <PhoneChanges session={session} live={live} wake={wake ?? ""} />
    ) : pane === "files" ? (
        <FilesPane sessionId={session.id} live={live} active={active} />
    ) : pane === "artifacts" ? (
        // A Markdown deliverable draws with the Drive viewer's words.
        <ClientMessages
            namespaces={["driveViewer"]}
            fallback={<ui.Skeleton className="h-24 w-full" />}
        >
            <SessionArtifacts sessionId={session.id} live={live} />
        </ClientMessages>
    ) : pane === "preview" ? (
        <PreviewPane
            sessionId={session.id}
            place={session.place}
            repoId={session.repoId}
            live={live}
            active={active}
            lastEdit={wake}
            onPick={onPick}
        />
    ) : pane === "browser" ? (
        <BrowserPane sessionId={session.id} live={live} active={active} />
    ) : pane === "changes" ? (
        <div className="h-full overflow-y-auto overscroll-contain">
            {/* Code lives under Polar, whose routes hand down no Agents catalog. */}
            <ClientMessages
                namespaces={["agents"]}
                fallback={<ui.Skeleton className="h-24 w-full" />}
            >
                <SessionTurns session={session} onStepped={() => setStepped((n) => n + 1)} />
                <SessionChanges
                    session={session}
                    wake={stepped ? `${wake ?? ""}#${stepped}` : wake}
                    active={active}
                />
            </ClientMessages>
        </div>
    ) : pane === "pull" ? (
        <div className="h-full overflow-y-auto overscroll-contain">
            <ClientMessages
                namespaces={["agents"]}
                fallback={<ui.Skeleton className="h-24 w-full" />}
            >
                <SessionPullTab session={session} active={active} />
            </ClientMessages>
        </div>
    ) : live ? (
        <div className="flex h-full min-h-0 flex-col gap-2">
            <InterfaceButton sessionId={session.id} />
            <SessionTerminal session={session} />
        </div>
    ) : (
        <ui.EmptyState
            icon={<SquareTerminal className="size-5" />}
            title={t("code.pane.terminalEnded")}
        />
    );
    return (
        <div className="flex h-full min-h-0 flex-col gap-2">
            {live && active && session.place === "local" ? <PausedBanner sessionId={session.id} /> : null}
            <div className="min-h-0 flex-1">{body}</div>
        </div>
    );
}

/** A server that has not listened by then is said so, and can be started again. */
const PREVIEW_WAIT_MS = 60_000;

/**
 * The repository's preview command, started in the checkout on a press. The
 * pane's own polling brings the preview up once the server listens.
 */
function PreviewStart({ sessionId, command }: { sessionId: string; command: string }) {
    const t = useTranslations("polar");
    const [pending, startTransition] = useTransition();
    const [state, setState] = useState<
        { kind: "idle" | "started" } | { kind: "error"; text: string }
    >({ kind: "idle" });
    useEffect(() => {
        if (state.kind !== "started") return;
        const timer = setTimeout(
            () => setState({ kind: "error", text: t("code.preview.startSlow") }),
            PREVIEW_WAIT_MS
        );
        return () => clearTimeout(timer);
    }, [state, t]);
    const start = () =>
        startTransition(async () => {
            const result = await startSessionPreviewAction(sessionId).catch(() => ({
                error: t("code.preview.startFailed")
            }));
            setState(result.error ? { kind: "error", text: result.error } : { kind: "started" });
        });
    return (
        <div className="flex min-w-0 max-w-full flex-col items-center gap-1 px-4">
            <ui.Button size="sm" onClick={start} disabled={pending || state.kind === "started"}>
                <SquareTerminal className="size-4 shrink-0" />
                {t("code.preview.start")}
            </ui.Button>
            <code
                className="min-w-0 max-w-full truncate text-xs text-muted-foreground"
                title={command}
            >
                {command}
            </code>
            {state.kind === "started" ? (
                <p className="text-xs text-muted-foreground" role="status">
                    {t("code.preview.starting")}
                </p>
            ) : state.kind === "error" ? (
                <p className="text-xs text-danger" role="alert">
                    {state.text}
                </p>
            ) : null}
        </div>
    );
}

/**
 * The session's terminal with tabs: the agent's own first, then any shells
 * opened beside it in the same container. Every tab stays mounted while it is
 * open, so switching never drops a shell; closing one ends it. Shells are a
 * container's, so a session on somebody's own computer has only the agent's.
 */
function SessionTerminal({ session }: { session: SessionView }) {
    const t = useTranslations("polar");
    const { tabs, setTabs, close, restored, dismissRestored } = useKeptShells(
        session.id,
        session.place === "local"
    );
    const plain = useSessionTerminalLinks(session.id, usePolarPane()?.open);
    const splittable = session.place === "local" && tabs.shells.length < shellTabs.SHELL_TABS_MAX;
    const links = useMemo(
        () =>
            splittable
                ? { ...plain, split: () => setTabs((now) => shellTabs.splitShellTab(now)) }
                : plain,
        [plain, splittable, setTabs]
    );
    const [renaming, setRenaming] = useState<number | null>(null);
    const [focused, setFocused] = useState<"agent" | number>("agent");
    const panes = shellTabs.shellPanes(tabs);
    const split = panes.length > 1;
    const area = useRef<HTMLDivElement>(null);
    const shellName = (shell: number) =>
        tabs.names?.[shell] ?? t("code.shells.shell", { number: shell });
    const focusPane = (pane: "agent" | number) => {
        setFocused(pane);
        area.current
            ?.querySelector<HTMLElement>(`[data-pane="${pane}"] textarea`)
            ?.focus();
    };
    // Taken before the terminal sees them. Chords with Alt and Shift, so a
    // shell keeps its own Control keys.
    const paneKeys = (event: ReactKeyboardEvent) => {
        if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
        const other = panes.find((pane) => pane !== focused) ?? panes[0]!;
        const run: Record<string, (() => void) | undefined> = {
            KeyR: () => setTabs((now) => shellTabs.splitShellTab(now)),
            KeyD: () => setTabs((now) => shellTabs.splitShellTab(now, true)),
            KeyW: () => {
                if (typeof focused === "number") close(focused);
            },
            Enter: () => setTabs((now) => shellTabs.expandPane(now, focused)),
            ArrowLeft: () => focusPane(other),
            ArrowRight: () => focusPane(other),
            ArrowUp: () => focusPane(other),
            ArrowDown: () => focusPane(other)
        };
        const step = run[event.code];
        if (!step || session.place !== "local") return;
        event.preventDefault();
        event.stopPropagation();
        step();
    };
    const paneClass = (pane: "agent" | number) =>
        ui.cn(
            "min-h-[50px] min-w-[50px] flex-1 flex-col",
            panes.includes(pane) ? "flex" : "hidden",
            pane !== tabs.active && "order-last",
            split && "rounded-md ring-1",
            split && (focused === pane ? "ring-ring" : "opacity-75 ring-transparent")
        );
    const canOpen = session.place === "local" && tabs.shells.length < shellTabs.SHELL_TABS_MAX;
    const tabClass = (on: boolean) =>
        ui.cn(
            "inline-flex min-w-0 shrink-0 items-center gap-1 rounded-md px-2 py-1 text-sm",
            on
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
        );
    return (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
            {session.place === "local" ? (
                <div
                    role="tablist"
                    aria-label={t("code.shells.tabs")}
                    className="flex min-w-0 items-center gap-1 overflow-x-auto"
                >
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tabs.active === "agent"}
                        className={ui.cn("whitespace-nowrap", tabClass(tabs.active === "agent"))}
                        onClick={() => setTabs((now) => shellTabs.showShellTab(now, "agent"))}
                    >
                        {t("code.shells.agent")}
                    </button>
                    {tabs.shells.map((shell) => (
                        <span key={shell} className={tabClass(tabs.active === shell)}>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={tabs.active === shell}
                                className="whitespace-nowrap"
                                onClick={() => setTabs((now) => shellTabs.showShellTab(now, shell))}
                                onDoubleClick={() => setRenaming(shell)}
                                onKeyDown={(event) => {
                                    if (event.key === "F2") setRenaming(shell);
                                }}
                                aria-keyshortcuts="F2"
                            >
                                {renaming === shell ? null : shellName(shell)}
                            </button>
                            {renaming === shell ? (
                                <input
                                    autoFocus
                                    aria-label={t("code.shells.rename", { number: shell })}
                                    className="w-28 rounded bg-background px-1 text-sm"
                                    defaultValue={tabs.names?.[shell] ?? ""}
                                    maxLength={shellTabs.SHELL_NAME_MAX}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter") event.currentTarget.blur();
                                        if (event.key === "Escape") {
                                            event.stopPropagation();
                                            setRenaming(null);
                                        }
                                    }}
                                    onBlur={(event) => {
                                        const name = event.currentTarget.value;
                                        setTabs((now) =>
                                            shellTabs.renameShellTab(now, shell, name)
                                        );
                                        setRenaming(null);
                                    }}
                                />
                            ) : null}
                            <button
                                type="button"
                                className="rounded hover:text-foreground"
                                aria-label={t("code.shells.close", { number: shell })}
                                title={t("code.shells.close", { number: shell })}
                                onClick={() => close(shell)}
                            >
                                <X className="size-3.5 shrink-0" />
                            </button>
                        </span>
                    ))}
                    <button
                        type="button"
                        className={tabClass(false)}
                        disabled={!canOpen}
                        aria-label={t("code.shells.open")}
                        title={
                            canOpen
                                ? t("code.shells.open")
                                : t("code.shells.full", { count: shellTabs.SHELL_TABS_MAX })
                        }
                        onClick={() => setTabs(shellTabs.openShellTab)}
                    >
                        <Plus className="size-4 shrink-0" />
                    </button>
                </div>
            ) : null}
            {restored > 0 ? (
                <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 flex-1">
                        {t("code.shells.restored", { count: restored })}
                    </span>
                    <button
                        type="button"
                        className="flex size-6 shrink-0 items-center justify-center rounded hover:text-foreground [@media(pointer:coarse)]:size-11"
                        aria-label={t("code.shells.dismiss")}
                        onClick={dismissRestored}
                    >
                        <X className="size-3.5" aria-hidden />
                    </button>
                </p>
            ) : null}
            <div
                ref={area}
                onKeyDownCapture={paneKeys}
                className={ui.cn(
                    "flex min-h-0 flex-1 flex-col gap-2",
                    !tabs.below && "sm:flex-row"
                )}
            >
            <div
                data-pane="agent"
                onFocusCapture={() => setFocused("agent")}
                className={paneClass("agent")}
            >
                <TerminalPanel
                    links={links}
                    target={{ kind: "agent", sessionId: session.id }}
                    label={session.title}
                    height="h-full min-h-80"
                />
            </div>
            {tabs.shells.map((shell) => (
                <div
                    key={shell}
                    data-pane={shell}
                    onFocusCapture={() => setFocused(shell)}
                    className={paneClass(shell)}
                >
                    <TerminalPanel
                        links={links}
                        target={{ kind: "agent", sessionId: session.id, shell }}
                        label={shellName(shell)}
                        height="h-full min-h-80"
                    />
                </div>
            ))}
            </div>
        </div>
    );
}

/**
 * The agent's own interface, opened in the terminal beside the runner that
 * answers the thread's prompts. The terminal below switches to it.
 */
function InterfaceButton({ sessionId }: { sessionId: string }) {
    const t = useTranslations("polar");
    const [said, setSaid] = useState<string | null>(null);
    const [busy, startTransition] = useTransition();
    const open = () =>
        startTransition(async () => {
            const answer = await openAgentInterfaceAction(sessionId).catch(() => ({
                error: t("code.pane.interfaceFailed"),
                outcome: undefined
            }));
            if (answer.error) setSaid(answer.error);
            else if (answer.outcome === "interactive") setSaid(t("code.pane.interfaceAlready"));
            else if (answer.outcome === "busy") setSaid(t("code.pane.interfaceBusy"));
            else setSaid(null);
        });
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            <ui.Button
                type="button"
                size="sm"
                variant="outline"
                className={TOUCH_TARGET}
                onClick={open}
                disabled={busy}
            >
                <SquareTerminal className="size-4 shrink-0" aria-hidden />
                {t("code.pane.openInterface")}
            </ui.Button>
            {said ? (
                <p role="status" className="min-w-0 text-xs text-muted-foreground">
                    {said}
                </p>
            ) : null}
        </div>
    );
}

function FilesPane({
    sessionId,
    live,
    active
}: {
    sessionId: string;
    live: boolean;
    active: boolean;
}) {
    const t = useTranslations("polar");
    const [list, setList] = useState<FilesAnswer | null>(null);
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState("");
    const [picked, setPicked] = useState<string | null>(null);

    const read = useCallback(
        (signal?: AbortSignal) => {
            polls
                .sessionFiles(sessionId, signal)
                .then((result) => {
                    if (result?.answer) {
                        setList(result.answer);
                        setFailed(false);
                    } else setFailed(true);
                })
                .catch(() => setFailed(true));
        },
        [sessionId]
    );

    useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        read(controller.signal);
        if (!live) return () => controller.abort();
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") read(controller.signal);
        }, FILES_MS);
        return () => {
            controller.abort();
            window.clearInterval(timer);
        };
    }, [read, live, active]);

    const shown = useMemo(() => {
        if (list?.kind !== "files") return [];
        const needle = query.trim().toLowerCase();
        const matched = needle
            ? list.paths.filter((path) => path.toLowerCase().includes(needle))
            : list.paths;
        // Drawn a page at a time: a repository of twenty thousand files is a
        // list nobody scrolls, and the search is how one is found.
        return matched.slice(0, 500);
    }, [list, query]);

    if (list?.kind === "unavailable") {
        return (
            <ui.EmptyState
                icon={<FolderTree className="size-5" />}
                title={t("code.pane.filesUnavailable")}
            />
        );
    }

    return (
        <div className="flex h-full min-h-0 flex-col gap-3 md:flex-row">
            <div className="flex min-h-0 w-full shrink-0 flex-col gap-2 md:w-72">
                <div className="flex items-center gap-2">
                    <div className="relative min-w-0 flex-1">
                        <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                        <ui.Input
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder={t("code.pane.search")}
                            aria-label={t("code.pane.search")}
                            className="ps-8"
                        />
                    </div>
                    <ui.Button
                        variant="ghost"
                        size="icon"
                        className={TOUCH_TARGET}
                        onClick={() => read()}
                        aria-label={t("code.pane.refresh")}
                        title={t("code.pane.refresh")}
                    >
                        <RefreshCw className="size-4" />
                    </ui.Button>
                </div>
                <div className="max-h-48 min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-md border border-border md:max-h-none">
                    {list === null ? (
                        failed ? (
                            <p role="alert" className="p-3 text-sm text-muted-foreground">
                                {t("code.pane.filesFailed")}
                            </p>
                        ) : (
                            <div className="space-y-1.5 p-2" aria-busy>
                                {[0, 1, 2, 3, 4].map((key) => (
                                    <ui.Skeleton key={key} className="h-5 w-full" />
                                ))}
                            </div>
                        )
                    ) : shown.length === 0 ? (
                        <p className="p-3 text-sm text-muted-foreground">
                            {query ? t("code.pane.noMatch") : t("code.pane.empty")}
                        </p>
                    ) : (
                        <ul className="py-1">
                            {shown.map((path) => (
                                <li key={path}>
                                    <button
                                        type="button"
                                        onClick={() => setPicked(path)}
                                        title={path}
                                        className={ui.cn(
                                            "flex w-full min-w-0 items-center gap-1.5 px-2 py-1 text-start text-xs hover:bg-card-hover",
                                            picked === path && "bg-card-hover font-medium"
                                        )}
                                    >
                                        <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
                                        <span className="min-w-0 truncate" dir="rtl">
                                            <bdi>{path}</bdi>
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                {list?.kind === "files" && (list.truncated || list.paths.length > shown.length) ? (
                    <p className="text-xs text-muted-foreground">
                        {t("code.pane.more", { shown: shown.length, total: list.paths.length })}
                    </p>
                ) : null}
            </div>
            <div className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-md border border-border">
                {picked ? (
                    <FileView key={picked} sessionId={sessionId} path={picked} />
                ) : (
                    <ui.EmptyState
                        icon={<FileCode2 className="size-5" />}
                        title={t("code.pane.pick")}
                    />
                )}
            </div>
        </div>
    );
}

function PreviewPane({
    sessionId,
    place,
    repoId,
    live,
    active,
    lastEdit,
    onPick
}: {
    sessionId: string;
    place: SessionView["place"];
    repoId: string | null;
    live: boolean;
    active: boolean;
    lastEdit: string | null;
    onPick?: (element: PickedElement) => void;
}) {
    const t = useTranslations("polar");
    const appUrl = useAppUrl();
    const [answer, setAnswer] = useState<PreviewPortsAnswer | null>(null);
    const [failed, setFailed] = useState(false);
    const [port, setPort] = useState<number | null>(null);
    // Bumped by Reload: a new frame, since the page's own origin is opaque and
    // nothing outside it can tell it to reload.
    const [version, setVersion] = useState(0);
    const [device, setDevice] = useState<PreviewDevice>("full");
    const [follow, setFollow] = useState(true);
    // Where on a port a link in the terminal led.
    const asked = useAskedPort(sessionId);
    const taken = useRef(0);
    const [sub, setSub] = useState({ port: 0, path: "" });
    const { frame, picking, setPicking } = usePreviewPicker(onPick);

    // The agent's writes reload the page, once a burst of them settles. The
    // edit already on screen when the pane opened is not one.
    const seenEdit = useRef(lastEdit);
    useEffect(() => {
        if (!active || !follow || lastEdit === seenEdit.current) return;
        const timer = window.setTimeout(() => {
            seenEdit.current = lastEdit;
            setVersion((n) => n + 1);
        }, RELOAD_SETTLE_MS);
        return () => window.clearTimeout(timer);
    }, [active, follow, lastEdit]);

    const read = useCallback(
        (signal?: AbortSignal) => {
            polls
                .sessionPreview(sessionId, signal)
                .then((result) => {
                    if (result?.answer) {
                        setAnswer(result.answer);
                        setFailed(false);
                    } else setFailed(true);
                })
                .catch(() => setFailed(true));
        },
        [sessionId]
    );

    // Only a session in a container Polaris manages has ports to show.
    const contained = place === "local";
    useEffect(() => {
        if (!live || !contained || !active) return;
        const controller = new AbortController();
        read(controller.signal);
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") read(controller.signal);
        }, PORTS_MS);
        return () => {
            controller.abort();
            window.clearInterval(timer);
        };
    }, [read, live, contained, active]);

    const open = useMemo(() => (answer?.kind === "ports" ? answer.open : []), [answer]);
    useEffect(() => {
        if (!asked || asked.turn === taken.current || !open.includes(asked.port)) return;
        taken.current = asked.turn;
        setPort(asked.port);
        setSub({ port: asked.port, path: asked.path });
    }, [asked, open]);
    // The first server, until the one picked stops answering.
    useEffect(() => {
        if (open.length === 0) return;
        if (port === null || !open.includes(port)) setPort(open[0]!);
    }, [open, port]);

    if (!live)
        return (
            <ui.EmptyState icon={<Globe className="size-5" />} title={t("code.preview.ended")} />
        );
    if (!contained || answer?.kind === "unavailable") {
        return (
            <ui.EmptyState
                icon={<Globe className="size-5" />}
                title={t("code.preview.unavailable")}
            />
        );
    }
    if (!answer) {
        return failed ? (
            <p role="alert" className="p-3 text-sm text-muted-foreground">
                {t("code.preview.failed")}
            </p>
        ) : (
            <div className="flex h-full flex-col gap-2" aria-busy>
                <ui.Skeleton className="h-8 w-64 max-w-full" />
                <ui.Skeleton className="min-h-40 w-full flex-1" />
            </div>
        );
    }

    const inside =
        answer.inside.length > 0 ? (
            <p className="text-xs text-muted-foreground">
                {t("code.preview.inside", { ports: answer.inside.join(", ") })}
            </p>
        ) : null;
    if (open.length === 0 || port === null) {
        return (
            <div className="flex h-full flex-col items-center justify-center gap-2">
                <ui.EmptyState
                    icon={<Globe className="size-5" />}
                    title={t("code.preview.none")}
                    description={t("code.preview.noneHint")}
                />
                {/* The same facts the start action checks: never a button it refuses. */}
                {previewStartBlock({ over: !live, place, repoId, command: answer.command }) ===
                null ? (
                    <PreviewStart sessionId={sessionId} command={answer.command} />
                ) : null}
                {inside}
            </div>
        );
    }

    const path = `${answer.base}/${port}/${sub.port === port ? sub.path : ""}`;
    const address = `${appUrl}${path}`;
    return (
        <div className="flex h-full min-h-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div
                    role="group"
                    aria-label={t("code.preview.ports")}
                    className="flex min-w-0 flex-1 basis-full items-center gap-1 overflow-x-auto sm:basis-0"
                >
                    {open.map((one) => (
                        <ui.Button
                            key={one}
                            size="sm"
                            variant={one === port ? "secondary" : "ghost"}
                            aria-pressed={one === port}
                            onClick={() => {
                                setPort(one);
                                setSub({ port: 0, path: "" });
                            }}
                            className={`shrink-0 ${TOUCH_TARGET}`}
                        >
                            {t("code.preview.port", { port: one })}
                        </ui.Button>
                    ))}
                </div>
                {onPick ? (
                    <ui.Button
                        variant={picking ? "secondary" : "ghost"}
                        size="icon"
                        className={TOUCH_TARGET}
                        onClick={() => setPicking((on) => !on)}
                        aria-pressed={picking}
                        aria-label={t("code.preview.pick")}
                        title={t("code.preview.pick")}
                    >
                        <Crosshair className="size-4" />
                    </ui.Button>
                ) : null}
                <ui.Button
                    variant="ghost"
                    size="icon"
                    className={TOUCH_TARGET}
                    onClick={() => setVersion((n) => n + 1)}
                    aria-label={t("code.preview.reload")}
                    title={t("code.preview.reload")}
                >
                    <RotateCw className="size-4" />
                </ui.Button>
                {/* A phone already draws the page at a phone's width. */}
                <ui.SegmentedControl
                    size="sm"
                    className="max-sm:hidden"
                    aria-label={t("code.preview.device")}
                    value={device}
                    onValueChange={setDevice}
                    options={(["phone", "tablet", "full"] as const).map((one) => ({
                        value: one,
                        title: t(`code.preview.${one}`),
                        label:
                            one === "phone" ? (
                                <Smartphone
                                    className="size-4"
                                    aria-label={t("code.preview.phone")}
                                />
                            ) : one === "tablet" ? (
                                <Tablet className="size-4" aria-label={t("code.preview.tablet")} />
                            ) : (
                                <Monitor className="size-4" aria-label={t("code.preview.full")} />
                            )
                    }))}
                />
                <ui.CopyButton
                    value={address}
                    label={t("code.preview.address")}
                    className={`p-2 ${TOUCH_TARGET}`}
                />
                <a
                    href={path}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("code.preview.openTab")}
                    title={t("code.preview.openTab")}
                    className="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:size-11"
                >
                    <ExternalLink className="size-4" />
                </a>
            </div>
            {picking ? (
                <p role="status" className="text-xs text-muted-foreground">
                    {t("code.preview.picking")}
                </p>
            ) : null}
            <div className="flex min-h-0 min-w-0 flex-1 justify-center overflow-auto overscroll-contain">
                <iframe
                    ref={frame}
                    key={`${path}:${version}`}
                    src={path}
                    title={t("code.preview.frame", { port })}
                    sandbox={PREVIEW_FRAME_SANDBOX}
                    referrerPolicy="no-referrer"
                    style={PREVIEW_DEVICES[device] ? { width: PREVIEW_DEVICES[device] } : undefined}
                    className="h-full min-h-0 w-full max-w-full shrink-0 rounded-md border border-border bg-white"
                />
            </div>
            {/* A label, so the words toggle it too: the switch alone is small for a finger. */}
            <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground [@media(pointer:coarse)]:min-h-11">
                <ui.Switch
                    checked={follow}
                    onChange={setFollow}
                    aria-label={t("code.preview.follow")}
                />
                <span className="min-w-0 truncate" title={t("code.preview.follow")}>
                    {t("code.preview.follow")}
                </span>
            </label>
            {inside}
        </div>
    );
}

export function FileView({ sessionId, path }: { sessionId: string; path: string }) {
    const t = useTranslations("polar");
    const [file, setFile] = useState<FileAnswer | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        polls
            .sessionFile({ sessionId, path }, controller.signal)
            .then((result) => {
                if (result?.answer) setFile(result.answer);
                else setFailed(true);
            })
            .catch(() => setFailed(true));
        return () => controller.abort();
    }, [sessionId, path]);

    const name = path.split("/").at(-1) ?? path;
    if (file?.kind === "text") {
        return (
            <div className="flex h-full min-h-0 flex-col">
                <p
                    className="truncate border-b border-border px-3 py-2 font-mono text-xs"
                    title={path}
                >
                    {path}
                </p>
                <div className="min-h-0 flex-1 overflow-auto overscroll-contain">
                    <CodeSurface
                        code={file.text}
                        language={languageForFile(name)?.id ?? null}
                        ariaLabel={path}
                        readOnly
                    />
                </div>
            </div>
        );
    }
    const reason =
        failed || file?.kind === "unavailable"
            ? t("code.pane.fileFailed")
            : file?.kind === "binary"
              ? t("code.pane.binary")
              : file?.kind === "tooLarge"
                ? t("code.pane.tooLarge")
                : file?.kind === "missing"
                  ? t("code.pane.missing")
                  : null;
    if (reason)
        return (
            <ui.EmptyState
                icon={<FileCode2 className="size-5" />}
                title={reason}
                description={path}
            />
        );
    return (
        <div className="space-y-2 p-3" aria-busy>
            {[0, 1, 2, 3, 4, 5].map((key) => (
                <ui.Skeleton key={key} className="h-4 w-full" />
            ))}
        </div>
    );
}
