"use client";

/**
 * Polar's Code side.
 *
 * A Chat / Code switch at the top of Polar, the way the chat apps that also run
 * coding agents lay theirs out. Code is the same chat - the same welcome, the
 * same composer (`polar-composer`), the same thread and the same history in the
 * sidebar - with the agent where Chat's composer has its model, and the
 * repository and branch in a bar above the task (`polar-code-context`).
 *
 * Code never answers with the chat model. Sending starts an Agents session
 * through the Agents app's own `startSessionAction` - the same harness, Enigma
 * included, the same checks and the same row - and the thread is that session's
 * own messages and events, with the full session page one click away.
 *
 * The history is the person's own sessions, each task once, a page at a time
 * (`lib/polar/code-history`), listed beside their chats by `PolarThreads`.
 *
 * Somebody who cannot use Agents sees Code switched off with the reason, and
 * somebody who can only read sessions can follow them but not start one.
 */

import { CodeExtraRepos } from "./code-extra-repos";
import { newDraftKey, useKeptDraft } from "@/components/polar/use-kept-draft";
import { keptFetch, onPhone } from "@/lib/polar/phone/kept";
import { newClientKey } from "@/lib/offline/outbox";
import { keepPrompt } from "@/lib/polar/phone/offline-sends";
import { WaitingPrompts } from "@/components/polar/phone/waiting";
import Link from "next/link";
import { runAction } from "@/lib/run-action";
import { splitHunks, type Hunk } from "@/lib/polar/hunks";
import { RefPreview } from "@/components/polar/ref-preview";
import { useRewindDialog } from "@/components/polar/rewind-dialog";
import { linkRefs } from "@/lib/polar/ref-links";
import { rewindCommand, rewindTurnId } from "@/lib/polar/code-rewind";
import { sessionViewSubject } from "@/lib/notifications/view-subject";
import { readSessionMessage } from "@/lib/agents/session-lifecycle-shared";
import { CONTINUE_PROMPT } from "@/lib/polar/turn-stops";
import { fromWire } from "@/lib/app-bundles/wire";
import { readPoll, sendAction, useUnmountSignal } from "@/lib/poll-fetch";
import { mergeCodeRows } from "@/lib/polar/code-history";
import { keepThread, keptThread } from "@/lib/polar/thread-cache";
import { REPLY_TO_KEY, readStored, takeStored, writeStored } from "@/lib/polar/stored";
import { CODE_AGENT_STORAGE_KEY, customAgentKey } from "@/lib/polar/agents/shared";
import type { EnginePolicy } from "@/lib/polar/agents/code-sources";
import {
    AUTOMATIC_PICK,
    CODE_PICK_STORAGE_KEY,
    isAutomaticPick,
    liveSourceFor,
    migrateStoredAgent,
    polarSourcesFor,
    POLAR_RUNTIME,
    readStoredPick,
    resolveCodeEngine,
    type CodePick,
    type CodeSource
} from "@/lib/polar/agents/code-sources";
import { CodeModelPicker } from "@/components/polar/code-model-picker";
import { neighborSession, useCodeKeys } from "@/components/polar/polar-code-keys";
import {
    runConfigCommand,
    useCodeSteps,
    useCodeTheme,
    useWorkflowSettings
} from "@/components/polar/polar-display";
import { StepsOffer, StepsToggle } from "@/components/polar/code-steps-view";
import { CodeActions } from "@/components/polar/actions/code-actions";
import { DEFAULT_CODE_STEP_VIEW } from "@/lib/polar/code-steps";
import {
    PaneActions,
    onSessionFiles,
    onSessionPick,
    usePolarPane
} from "@/components/polar/workbench/pane";
import { CodeAccountSwitch } from "@/components/polar/code-account-switch";
import { CodeAgentSwitch, canSwitchAgent } from "@/components/polar/code-agent-switch";
import { KNOWN_ENGINES } from "@/components/polar/session-engine";
import { CodeStartOptions } from "@/components/polar/code-start-options";
import {
    SavedMachinePicker,
    STANDARD_MACHINE,
    useSavedMachines
} from "@/components/polar/machine/saved-machine-picker";
import {
    AUTO as AUTO_ENVIRONMENT,
    CodeEnvironmentPicker,
    SessionEnvironmentButton,
    environmentField,
    useCodeEnvironments
} from "@/components/polar/code-environment";
import { engineOptions, NATIVE_ENGINE } from "@/lib/polar/native/engine-choice";
import { CodeView } from "@/components/json-view";
import { watchSession } from "@/components/polar/session-watch";
import { useSessionScope } from "@/components/session-scope";
import { Shimmer } from "@/components/polar/elements/shimmer";
import { BusyVerb } from "@/components/polar/elements/busy-verb";
import { Reasoning } from "@/components/polar/elements/reasoning";
import { BusyTip } from "@/components/polar/elements/busy-tip";
import { CodeBootDetail, CodeBootLine } from "@/components/polar/polar-code-boot";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { SessionDetailsButton } from "@/components/polar/session-lifecycle/session-details";
import { ThinkingOrb } from "@/components/polar/motion/thinking-orb";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, cn, CopyIcon, SegmentedControl, useCopied, useToast } from "@polaris/ui";
import { useRouter } from "next/navigation";
import * as settingsPath from "@/lib/polar/settings-path";
import * as subagentSizing from "@/lib/polar/subagents/sizing";
import { ConversationEmptyState } from "@/components/polar/elements/conversation";
import { PolarThreadFrame, PolarWelcome } from "@/components/polar/polar-layout";
import { Suggestion, Suggestions } from "@/components/polar/elements/suggestion";
import { usePhraseMoment } from "@/components/polar/use-phrase-moment";
import * as greeting from "@/lib/polar/greeting";
import {
    Message,
    MessageAction,
    MessageContent,
    MessageResponse
} from "@/components/polar/elements/message";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useId,
    useMemo,
    useRef,
    useState,
    useTransition,
    type Dispatch,
    type ReactNode,
    type RefObject,
    type SetStateAction
} from "react";
import { CodeSystemLine } from "@/components/polar/code-system-line";
import type { GithubAppGap } from "@/lib/github-app-reach";
import type { SpareTask } from "@/lib/agents/session-prepare";
import type { VoiceNotice } from "@/components/polar/polar-voice";
import { GithubAppGapNotice } from "@/components/github-app-gap";
import * as core from "@polaris/core";
import { codePlaceTarget, placeOf, type CodePlaceTarget } from "@/lib/polar/code-place";
import * as acpProviders from "@/lib/agents/acp/providers";
import * as drafts from "@/lib/agents/draft-frames";
import { automaticChoice, type ModelChoice } from "@/lib/polar/shared";
import { usePolarUploads } from "@/components/polar/polar-uploads";
import { readSnapshot, writeSnapshot } from "@/lib/snapshot-cache";
import { offersFastMode } from "@/lib/polar/fast-mode";
import {
    POLAR_ATTACHMENT_MOST,
    POLAR_ATTACHMENT_TYPES,
    POLAR_COMMAND_PROMPT_MAX
} from "@/lib/polar/shared";
import { type ModelSelectorProvider } from "@/components/polar/elements/model-selector";
import { PolarComposer, type PolarVoiceKit } from "@/components/polar/polar-composer";
import { CodeVoiceCall, type VoiceWatch } from "@/components/polar/code-voice-call";
import type { RealtimeLink } from "@/lib/polar/realtime-link";
import { parseVoiceDelegation } from "@/lib/polar/voice-handoff";
import { useCodeSlash } from "@/components/polar/polar-code-slash";
import type { Mention } from "@/lib/polar/menu/mentions";
import type { MenuGroupId } from "@/lib/polar/menu/rows";
import { useDraftMentions } from "@/components/polar/menu/menu-store";
import { useCodeSuggestion } from "@/components/polar/code-suggestion";
import * as codeCommands from "@/lib/polar/code-commands";
import * as goals from "@/lib/polar/goals";
import { finishActive, type FinishMode } from "@/lib/polar/finish";
import { goalStateKey, PolarGoalBar } from "@/components/polar/polar-goal";
import {
    CommandForm,
    usePolarCommands,
    type CommandDraft
} from "@/components/polar/polar-commands";
import { ContextBar } from "@/components/polar/polar-context";
import {
    MessageToolbar,
    useTapToReveal,
    useCompactActions,
    type ToolbarEntry
} from "@/components/polar/message-toolbar";
import * as codeStatus from "@/lib/polar/code-status";
import {
    CodeContextCard,
    CodeSessionMenu,
    CodeQueuedList,
    CodeStatusLine,
    downloadTranscript
} from "@/components/polar/polar-code-status";
import { estimateTokens } from "@/lib/polar/compaction";
import {
    CodeIssueChip,
    CodeSkillTag,
    CodePersonaChip,
    type PickedIssue,
    CodeWhereChip,
    CodeSessionBar,
    NO_REPO,
    CODE_EFFORT_KEY,
    codeEffort,
    PERMISSION_MODE_KEY,
    SURFACE_KEY,
    CODE_PLACE_KEY,
    CodePlacePicker,
    CodeFolderChip,
    useCodeComputers,
    useThisComputer,
    readCodeEffort,
    PermissionModePicker,
    SessionSurfacePicker,
    readPermissionMode,
    readRepo,
    REPOS_ROUTE,
    useRepoName,
    knownRepoName,
    rememberRepoName
} from "@/components/polar/polar-code-context";
import { githubRepoOf } from "@/lib/agents/repo-ref";
import type { PendingPermission } from "@/lib/agents/session-permissions";
import { CodeAskCard, CodeTodos } from "@/components/polar/polar-code-asks";
import { sessionPath } from "@/components/polar/session-lifecycle/session-details";
import { useReveal } from "@/components/polar/secret-reveal";
import { MASK_MARK, maskEntry, maskHunks } from "@/lib/polar/secret-mask";
import { scrubOutput } from "@/lib/polar/live/shape";
import { CodeSubagents } from "@/components/polar/polar-code-subagents";
import { ThreadFindBar } from "@/components/polar/thread-find-bar";
import { SelectionQuote } from "@/components/polar/selection-quote";
import { withQuote } from "@/lib/polar/quote";
import { turnChanges } from "@/lib/polar/turn-changes";
import { TurnChangesCard } from "@/components/polar/turn-changes-card";
import type { PolarCodeTask } from "@/lib/polar/code-task";
import type {
    PolarCodeAccess,
    PolarCodeChoices,
    PolarCodeEntry,
    PolarCodeOverview,
    PolarCodeRow,
    PolarCodeThread
} from "@/lib/polar/code";
import type { SessionView } from "@/lib/agents/session-service";
import type { WorkspacePane } from "@/components/polar/polar-code-workspace";
import type { PlusMenuView } from "@/components/polar/composer-plus-menu";
import {
    Bot,
    BookmarkPlus,
    History,
    Code2,
    FolderTree,
    GitCompare,
    Globe,
    MousePointer2,
    SquareTerminal,
    MessageSquare,
    PanelRight,
    Pencil,
    Reply,
    Search,
    RotateCcw,
    RotateCw,
    ShieldCheck,
    Square,
    TriangleAlert,
    Volume2,
    X
} from "lucide-react";
import * as answerActions from "@/components/polar/polar-answer-actions";
import type { PolarMark } from "@/lib/polar/answer-feedback";
import { pickedContext, PICKS_MAX, type Picked } from "@/lib/agents/preview-picker";
import { PickedChips } from "@/components/preview/picked-chips";
import { promptTitle } from "@/lib/agents/session-title-text";
import dynamic from "next/dynamic";
import { writeClipboardText } from "@polaris/ui/clipboard";

/** `/memory`'s panel: loaded when it is opened, with the server actions it calls. */
const RepoMemorySection = dynamic(
    () =>
        import("@/app/(app)/polar/code-review/repo-memory-section").then(
            (module) => module.RepoMemorySection
        ),
    { ssr: false }
);

/** Loaded when somebody asks for the shortcuts: the settings are not needed to read a thread. */
const ShortcutsDialog = dynamic(
    () =>
        import("@/components/shortcuts/shortcuts-dialog").then((module) => module.ShortcutsDialog),
    { ssr: false }
);

/** Loaded after the thread, not with it: its terminal is not needed to read one. */
const PolarCodeWorkspace = dynamic(
    () =>
        import("@/components/polar/polar-code-workspace").then(
            (module) => module.PolarCodeWorkspace
        ),
    { ssr: false }
);

const PausedBanner = dynamic(
    () => import("@/components/polar/machine/paused-banner").then((module) => module.PausedBanner),
    { ssr: false }
);

/** A session's pull request and its Share button, in the Agents app's words.
 *  Drawn only where somebody can steer the session, so loaded there. */
const SessionTools = dynamic(
    () =>
        Promise.all([
            import("@/components/agents/sessions/session-pull"),
            import("@/components/agents/sessions/share-button"),
            import("@/components/i18n/client-namespaces")
        ]).then(
            ([pull, share, i18n]) =>
                function SessionTools({ session }: { session: SessionView }) {
                    return (
                        <i18n.ClientMessages namespaces={["agents"]} fallback={null}>
                            {session.pullRequest ? <pull.SessionPull session={session} /> : null}
                            <share.SessionShareButton
                                sessionId={session.id}
                                title={session.title}
                            />
                        </i18n.ClientMessages>
                    );
                }
        ),
    { ssr: false }
);

export type PolarMode = "chat" | "code";

/** A Code task Polar answers itself, handed to Chat: what to send, on which
 *  model, about which repository (none for an empty workspace). */
export interface PolarTask {
    text: string;
    choice: ModelChoice;
    code: PolarCodeTask | null;
    mentions?: Mention[];
}

const MODE_KEY = "polar.mode";
const OVERVIEW_KEY = "polar.code.overview.v2";
/** The persona picked last ("agent:<id>"), or a pick kept before Code was
 *  model-first, migrated on the first load (`migrateStoredAgent`). */
const AGENT_KEY = CODE_AGENT_STORAGE_KEY;
/** The repository picked last, "No repository" included, for the next visit. */
const REPO_KEY = "polar.code.repo";
/** How often the history is asked again while Code is on screen. */
const LIST_MS = 10_000;
/** How often a live session's thread is asked again. */
const THREAD_MS = 3000;
/** The most a prompt may say; the start schema has the final word. */
const PROMPT_MAX = 20_000;

/** The server groups a Code composer's menus list. */
const START_SLASH_GROUPS: readonly MenuGroupId[] = ["prompts", "servers"];
const MENTION_GROUPS: readonly MenuGroupId[] = [
    "files",
    "chats",
    "projects",
    "agents",
    "resources",
    "people"
];

/** A change sent to one of the `/api/polar/code` routes; rejects when it was
 *  not answered, the way `runAction` expects. */
async function postCode<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    const answer = (await response.json()) as { value?: unknown };
    return fromWire(answer.value) as T;
}

/** How long "Stopping..." waits for the session to leave working once the
 *  stop answered, before Stop is offered again. */
const STOP_SETTLE_MS = 5_000;

/** How often an open Code asks again for its spare, well inside the spare's
 *  shortest expiry so it never lapses while somebody is still typing. */
const WARM_EVERY_MS = 50_000;

/** How long a pick rests before the machine is prepared for it, so stepping
 *  through a list does not start a checkout for each entry. */
const WARM_SETTLE_MS = 600;

function askForSpare(task: SpareTask | null): void {
    if (document.visibilityState !== "visible") return;
    void fetch("/api/polar/code/warm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task })
    }).catch(() => undefined);
}

/**
 * Keep a session machine waiting while Code is open (`session-spares`): asked
 * on opening, when the repository or agent picked changes, and again while the
 * tab is in view. A spare is nearly free while it waits, and with the pick
 * already in it a sent message starts at once. Best effort - a failure only
 * means the session starts the ordinary way.
 */
function useSpareWarmup(enabled: boolean, task: SpareTask | null): void {
    const latest = useRef(task);
    latest.current = task;
    const key = task && JSON.stringify(task);
    useEffect(() => {
        if (!enabled || !key) return;
        const settle = window.setTimeout(() => askForSpare(latest.current), WARM_SETTLE_MS);
        return () => window.clearTimeout(settle);
    }, [enabled, key]);
    useEffect(() => {
        if (!enabled) return;
        const ask = () => askForSpare(latest.current);
        ask();
        const timer = window.setInterval(ask, WARM_EVERY_MS);
        document.addEventListener("visibilitychange", ask);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", ask);
        };
    }, [enabled]);
}

/** A title for a session started from a prompt, until its model title
 *  arrives: the first line that reads as words, cut to fit (`promptTitle`). */
export const titleFromPrompt = promptTitle;

/** One block of a session's thread: something somebody said, or the run of
 *  steps the agent took between two messages, folded the way Chat folds an
 *  answer's tool calls. */
export type CodeBlock =
    | { readonly kind: "message"; readonly entry: PolarCodeEntry }
    | { readonly kind: "work"; readonly entries: readonly PolarCodeEntry[] };

/** The thread's entries as Chat draws them: each message on its own, and the
 *  events between two messages folded into one block. */
export function codeBlocks(entries: readonly PolarCodeEntry[]): CodeBlock[] {
    const blocks: CodeBlock[] = [];
    for (const entry of entries) {
        const last = blocks.at(-1);
        if (entry.type === "message") blocks.push({ kind: "message", entry });
        else if (last?.kind === "work")
            blocks[blocks.length - 1] = { kind: "work", entries: [...last.entries, entry] };
        else blocks.push({ kind: "work", entries: [entry] });
    }
    return blocks;
}

/**
 * What can be asked again: the person's last message and, when the agent
 * answered it, that answer. Polaris's own lines are passed over. An agent
 * session's conversation cannot be cut back, so only the last turn is retried,
 * as a new one. Pure.
 */
export function codeRetryOf(entries: readonly PolarCodeEntry[]): {
    ask: PolarCodeEntry | null;
    answer: PolarCodeEntry | null;
} {
    let answer: PolarCodeEntry | null = null;
    for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index]!;
        if (entry.type !== "message" || entry.role === "system") continue;
        if (entry.role === "user") return { ask: entry, answer };
        answer ??= entry;
    }
    return { ask: null, answer: null };
}

/** The person's own sessions as the sidebar lists them, a page at a time. */
export interface PolarCodeHistory {
    /** Null until the first answer, unless an earlier one is cached in this tab. */
    readonly rows: readonly PolarCodeRow[] | null;
    readonly more: boolean;
    readonly loadingMore: boolean;
    readonly loadMore: () => void;
    /** Takes a finished session out of the list at once, and puts it back
     *  when the server refuses. False when it was put back. */
    readonly remove: (id: string) => Promise<boolean>;
    /** Renames a session at once, and puts the old name back on a refusal. */
    readonly rename: (id: string, title: string) => Promise<boolean>;
    /** Pins, lets go or archives several at once, the same way. */
    readonly act: (action: SessionAct, ids: readonly string[]) => Promise<boolean>;
    /** Stops one that is running; it stays in the list. */
    readonly stop: (id: string) => Promise<boolean>;
}

/** What the list does to several sessions in one request. */
export type SessionAct = "pin" | "unpin" | "archive";

export interface PolarCodeState {
    /** What is on screen: Chat unless Code was picked and is open to this account. */
    readonly mode: PolarMode;
    readonly setMode: (mode: PolarMode) => void;
    /** Null until it is known. */
    readonly access: PolarCodeAccess | null;
    readonly history: PolarCodeHistory;
    /** The session on screen, or null for a new task. */
    readonly selected: string | null;
    /** Opens a session on the Code side, or a new task with null. */
    readonly open: (id: string | null) => void;
    readonly refresh: () => void;
}

/** The switch's state and the Code side's data, owned by Polar's chat. */
export function usePolarCode({
    enabled = true,
    always = false
}: {
    enabled?: boolean;
    /** Keep the list read on the Chat side too: the workbench shows both. */
    always?: boolean;
} = {}): PolarCodeState {
    // In a tab the lists are the workbench's, and what is open is the tab's.
    const pane = usePolarPane();
    const first = pane?.tab.target;
    const [picked, setPicked] = useState<PolarMode>(
        first?.kind === "session" || (first?.kind === "new" && first.mode === "code")
            ? "code"
            : "chat"
    );
    const [ownAccess, setAccess] = useState<PolarCodeAccess | null>(null);
    const access = pane ? pane.access : ownAccess;
    const [rows, setRows] = useState<readonly PolarCodeRow[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [selected, setSelected] = useState<string | null>(
        first?.kind === "session" ? first.sessionId : null
    );
    /** Whether a page past the first was read: a refresh then keeps them. */
    const paged = useRef(false);
    const signal = useUnmountSignal();

    const took = useCallback((answer: PolarCodeOverview) => {
        setAccess(answer.access);
        setRows((current) => mergeCodeRows(paged.current ? current : null, answer.sessions));
        if (!paged.current) setNext(answer.next ?? null);
    }, []);

    // Before the first paint, so a panel that was left on Code opens on it
    // with the access it had, instead of drawing Chat for a frame and
    // swapping (test/polar/code-start-layout.test.tsx).
    useLayoutEffect(() => {
        if (pane) return;
        if (readStored(MODE_KEY) === "code") setPicked("code");
        const cached = readStored(OVERVIEW_KEY, "session");
        if (!cached) return;
        try {
            took(JSON.parse(cached) as PolarCodeOverview);
        } catch {
            // A cache from another build: the first answer replaces it.
        }
    }, [took]);

    const refreshShared = pane?.refreshCode;
    const refresh = useCallback(() => {
        if (refreshShared) return refreshShared();
        readPoll<PolarCodeOverview>("/api/polar/code", {}, signal(), keptFetch)
            .then((answer) => {
                took(answer);
                writeStored(OVERVIEW_KEY, JSON.stringify(answer), "session");
            })
            // Keep what was on screen: the next ask tries again.
            .catch(() => undefined);
    }, [signal, took, refreshShared]);

    const reads = enabled && !pane;
    useEffect(() => {
        if (reads) refresh();
    }, [reads, refresh]);

    const loadMore = useCallback(() => {
        if (!next || loadingMore) return;
        setLoadingMore(true);
        readPoll<PolarCodeOverview>("/api/polar/code", { after: next }, signal())
            .then((answer) => {
                paged.current = true;
                setRows((current) => mergeCodeRows(current, answer.sessions));
                setNext(answer.next ?? null);
            })
            .catch(() => undefined)
            .finally(() => setLoadingMore(false));
    }, [next, loadingMore, signal]);

    const edit = useCallback(
        (body: { action: "delete" | "rename"; sessionId: string; title?: string }) =>
            sendAction<{ ok: boolean }>("/api/polar/code/edit", body, signal())
                .then((answer) => answer.ok)
                .catch(() => false),
        [signal]
    );

    const remove = useCallback(
        async (id: string) => {
            const row = rows?.find((each) => each.id === id);
            if (!row) return false;
            setRows((current) => current?.filter((each) => each.id !== id) ?? null);
            setSelected((current) => (current === id ? null : current));
            const ok = await edit({ action: "delete", sessionId: id });
            if (!ok) setRows((current) => mergeCodeRows(current, [row]));
            // The cached first page must not bring it back on the next visit.
            else refresh();
            return ok;
        },
        [rows, edit, refresh]
    );

    const rename = useCallback(
        async (id: string, title: string) => {
            const before = rows?.find((each) => each.id === id)?.title;
            if (before === undefined || before === title) return true;
            const retitle = (value: string) =>
                setRows(
                    (current) =>
                        current?.map((each) =>
                            each.id === id ? { ...each, title: value } : each
                        ) ?? null
                );
            retitle(title);
            const ok = await edit({ action: "rename", sessionId: id, title });
            if (!ok) retitle(before);
            return ok;
        },
        [rows, edit]
    );

    const act = useCallback(
        async (action: SessionAct, ids: readonly string[]) => {
            const wanted = new Set(ids);
            const before = (rows ?? []).filter((each) => wanted.has(each.id));
            const at = action === "pin" ? new Date().toISOString() : null;
            setRows(
                (current) =>
                    (action === "archive"
                        ? current?.filter((each) => !wanted.has(each.id))
                        : current?.map((each) =>
                              wanted.has(each.id) ? { ...each, pinnedAt: at } : each
                          )) ?? null
            );
            const answer = await sendAction<{ ok: boolean; ids?: string[] }>(
                "/api/polar/code/edit",
                { action, sessionIds: [...ids] },
                signal()
            ).catch(() => ({ ok: false, ids: undefined }));
            // One that started again meanwhile stays, and so comes back.
            const done = new Set(answer.ok ? (answer.ids ?? ids) : []);
            const kept = before.filter((each) => !done.has(each.id));
            if (kept.length > 0) setRows((current) => mergeCodeRows(current, kept));
            if (answer.ok) refresh();
            return kept.length === 0;
        },
        [rows, refresh, signal]
    );

    const stop = useCallback(
        async (id: string) => {
            const answer = await sendAction<{ error?: string }>(
                "/api/polar/code/cancel",
                { sessionId: id },
                signal()
            ).catch(() => ({ error: "unreachable" }));
            refresh();
            return !answer.error;
        },
        [refresh, signal]
    );

    const mode: PolarMode = picked === "code" && access !== "none" ? "code" : "chat";

    useEffect(() => {
        if (!reads || (mode !== "code" && !always)) return;
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") refresh();
        }, LIST_MS);
        return () => clearInterval(timer);
    }, [reads, always, mode, refresh]);

    const setMode = useCallback((value: PolarMode) => {
        setPicked(value);
        writeStored(MODE_KEY, value);
    }, []);

    const openBeside = pane?.open;
    const open = useCallback(
        (id: string | null) => {
            // A new task in a tab that has a session is a tab of its own.
            if (id === null && openBeside && selected)
                return openBeside({ kind: "new", mode: "code" });
            setSelected(id);
            setMode("code");
        },
        [setMode, openBeside, selected]
    );

    const own = useMemo(
        () => ({ rows, more: next !== null, loadingMore, loadMore, remove, rename, act, stop }),
        [rows, next, loadingMore, loadMore, remove, rename, act, stop]
    );
    const history = pane?.history ?? own;

    return useMemo(
        () => ({ mode, setMode, access, history, selected, open, refresh }),
        [mode, setMode, access, history, selected, open, refresh]
    );
}

/** Chat / Code, beside Polar's name. */
export function PolarModeSwitch({ code }: { code: PolarCodeState }) {
    const t = useTranslations("polar");
    const closed = code.access === "none";
    return (
        <SegmentedControl<PolarMode>
            size="sm"
            aria-label={t("code.switchLabel")}
            value={code.mode}
            onValueChange={code.setMode}
            options={[
                {
                    value: "chat",
                    label: (
                        <span className="flex items-center gap-1">
                            <MessageSquare className="size-3.5 shrink-0" aria-hidden />
                            <span className="polar-mode-label">{t("code.chat")}</span>
                        </span>
                    ),
                    title: t("code.chat")
                },
                {
                    value: "code",
                    label: (
                        <span className="flex items-center gap-1">
                            <Code2 className="size-3.5 shrink-0" aria-hidden />
                            <span className="polar-mode-label">{t("code.code")}</span>
                        </span>
                    ),
                    title: closed ? t("code.noAccess") : t("code.code"),
                    disabled: closed
                }
            ]}
        />
    );
}

/** The choices read last in this tab, so the side panel and the full page open
 *  on them at once instead of filling in a moment later. Read again behind. */
let choicesCache: Choices | null = null;
/** The same, kept over a reload of the tab: the model picker is filled before
 *  the read answers. Dropped with the account (`snapshot-cache.ts`). */
const CHOICES_SNAPSHOT = "polar.code-choices";
const CHOICES_MAX_AGE_MS = 12 * 60 * 60 * 1000;
/** Told to every open Code when the repository pick changes in this tab; the
 *  `storage` event tells the other tabs. */
const REPO_EVENT = "polar:code-repo";

/** The repository a Code opens on: the one picked last when the choices are
 *  already known, else nothing until they are. */
export function initialRepo(cached: Choices | null, stored: string | null): string {
    if (!cached || !stored) return "";
    return stored === NO_REPO || cached.repos.some((repo) => repo.id === stored) ? stored : "";
}

/** A repository's id from its name, set up first when it is only on GitHub so
 *  far. Null when this person does not reach it. */
async function repoByName(name: string): Promise<string | null> {
    try {
        const page = await readPoll<{ items: { id: string; name: string }[] } | null>(REPOS_ROUTE, {
            query: name
        });
        const found = page?.items.find((entry) => entry.name === name);
        if (!found) return null;
        const fullName = githubRepoOf(found.id);
        const id = fullName
            ? (await postCode<{ id?: string }>(REPOS_ROUTE, { fullName })).id
            : found.id;
        if (id) rememberRepoName(id, name);
        return id ?? null;
    } catch {
        return null;
    }
}

/** What a new task offers - repositories and agents - read once Code may start
 *  one, and again on a refresh (after adding repositories on GitHub). */
function useCodeChoices(
    canStart: boolean,
    /** In a tab of its own, whose repository is nobody else's: the one it opens
     *  on by name, or null for the one picked last. */
    tab: { repo: string | null } | null = null
) {
    const startRepo = tab?.repo ?? null;
    const alone = tab !== null;
    // The cache is empty on a page's first load, so this matches the server's
    // render; it is only filled on screens opened after it.
    const [choices, setChoices] = useState<Choices | null>(() => choicesCache);
    const [error, setError] = useState<string | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [repoId, setRepoId] = useState(() =>
        startRepo ? "" : initialRepo(choicesCache, choicesCache ? readStored(REPO_KEY) : null)
    );
    // The pick as of now, for a refresh that lands after it changed.
    const picked = useRef(repoId);
    useEffect(() => {
        picked.current = repoId;
    }, [repoId]);
    const [pick, setPick] = useState<CodePick | null>(null);
    const [persona, setPersona] = useState<string | null>(null);

    const load = useCallback(() => {
        setRefreshing(true);
        void runAction(() => readPoll<Choices | null>("/api/polar/code/choices", {}), setError)
            .then((loaded) => {
                if (!loaded) return;
                setError(null);
                choicesCache = loaded;
                writeSnapshot(CHOICES_SNAPSHOT, loaded);
                setChoices(loaded);
                // A pick that is gone (a repository disconnected meanwhile) falls back.
                // One past the first page is asked about by id rather than taken
                // for gone because the page does not hold it.
                // Only a repository already set up: one listed from GitHub is set
                // up when somebody picks it, never by opening Code.
                const fallback = loaded.repos.find((repo) => !githubRepoOf(repo.id))?.id ?? NO_REPO;
                // The first load starts on the one picked last, checked like any pick.
                const current = picked.current || (startRepo ? "" : readStored(REPO_KEY)) || "";
                if (current === "" && startRepo)
                    void repoByName(startRepo).then((id) =>
                        setRepoId((now) => now || id || fallback)
                    );
                else if (current === "") setRepoId(fallback);
                else if (current === NO_REPO || loaded.repos.some((repo) => repo.id === current))
                    setRepoId((now) => now || current);
                else
                    void readRepo(current)
                        .then((found) => {
                            setRepoId((now) =>
                                !found && (now === current || now === "")
                                    ? fallback
                                    : now || current
                            );
                        })
                        .catch(() => setRepoId((now) => now || fallback));
                // The pick kept last; one kept as an agent before Code was
                // model-first maps to its source; else Automatic, which needs
                // nothing started. A persona opened from the agent settings
                // ("New task") brings its own pick.
                const legacy = readStored(AGENT_KEY) ?? "";
                const stored = readStoredPick(readStored(CODE_PICK_STORAGE_KEY));
                const migrated = migrateStoredAgent(
                    legacy,
                    loaded.code?.sources ?? [],
                    loaded.code?.personas ?? []
                );
                const opened = legacy.startsWith("agent:") ? migrated : null;
                setPersona((current) => current ?? opened?.persona ?? null);
                setPick(
                    (current) =>
                        current ?? opened?.pick ?? stored ?? migrated.pick ?? AUTOMATIC_PICK
                );
                if (!stored && migrated.pick) {
                    writeStored(CODE_PICK_STORAGE_KEY, JSON.stringify(migrated.pick));
                }
            })
            .finally(() => setRefreshing(false));
    }, [startRepo]);

    useEffect(() => {
        if (!canStart) return;
        // After the first paint, so it matches what the server drew.
        const kept = choicesCache
            ? null
            : readSnapshot<Choices>(CHOICES_SNAPSHOT, CHOICES_MAX_AGE_MS);
        if (kept) setChoices((current) => current ?? kept.value);
        load();
    }, [canStart, load]);
    // Coming back to the tab (after connecting an account in another one) asks
    // again, so a new account's models are in the picker without a reload.
    useEffect(() => {
        if (!canStart) return;
        const back = () => {
            if (document.visibilityState === "visible") load();
        };
        document.addEventListener("visibilitychange", back);
        return () => document.removeEventListener("visibilitychange", back);
    }, [canStart, load]);

    const choosePick = useCallback((next: CodePick) => {
        setPick(next);
        writeStored(CODE_PICK_STORAGE_KEY, JSON.stringify(next));
    }, []);
    const choosePersona = useCallback((id: string | null) => {
        setPersona(id);
        writeStored(AGENT_KEY, id ? customAgentKey(id) : POLAR_RUNTIME);
    }, []);

    const pickRepo = useCallback((id: string) => {
        setRepoId(id);
        writeStored(REPO_KEY, id);
        window.dispatchEvent(new CustomEvent(REPO_EVENT, { detail: id }));
    }, []);
    // A pick made in another Code - the full page, the side panel, another
    // tab - is this one's too, "No repository" like any other.
    useEffect(() => {
        if (alone) return;
        const follow = (id: unknown) => {
            if (typeof id === "string" && id !== "") setRepoId(id);
        };
        const local = (event: Event) => follow((event as CustomEvent<unknown>).detail);
        const other = (event: StorageEvent) => {
            if (event.key === REPO_KEY) follow(event.newValue);
        };
        window.addEventListener(REPO_EVENT, local);
        window.addEventListener("storage", other);
        return () => {
            window.removeEventListener(REPO_EVENT, local);
            window.removeEventListener("storage", other);
        };
    }, [alone]);

    return {
        choices,
        error,
        refreshing,
        load,
        repoId,
        setRepoId: pickRepo,
        pick,
        setPick: choosePick,
        persona,
        setPersona: choosePersona
    };
}

/**
 * The Code side, in Chat's own frame: a new task opens on the same welcome as a
 * new chat, and a session reads as a chat thread with the composer under it.
 * Where the task works is a chip under the composer; the history is the
 * sidebar's, beside the chats.
 */
/** A draft both of Polar's composers write: what is typed on a new
 *  conversation stays when Chat and Code are switched. */
export interface PolarSharedDraft {
    readonly value: string;
    readonly set: Dispatch<SetStateAction<string>>;
    /** The references in those words, which travel with them. */
    readonly mentions?: readonly Mention[];
    readonly setMentions?: (mentions: Mention[]) => void;
}

export function PolarCodeView({
    code,
    fullPage,
    draft = null,
    avatar,
    voiceKit,
    providers,
    onPolarTask,
    onHistory,
    onToggleHistory
}: {
    code: PolarCodeState;
    fullPage: boolean;
    /** Chat's draft, written here too while both sides are a new conversation. */
    draft?: PolarSharedDraft | null;
    /** Polar's avatar at the welcome's size, as Chat draws it. */
    avatar: ReactNode;
    /** Chat's microphone, so dictation works here exactly as it does there. */
    voiceKit: PolarVoiceKit;
    /** Chat's providers and models, for an agent that takes one. */
    providers: ModelSelectorProvider[] | null;
    /** A task Polar answers itself, handed to Chat with its repository. */
    onPolarTask: (task: PolarTask) => void;
    /** Shows the history, for "/resume". */
    onHistory: () => void;
    /** Shows or hides the history, for its shortcut; "/resume" when not given. */
    onToggleHistory?: () => void;
}) {
    const t = useTranslations("polar");
    const canStart = code.access === "manage";
    const keysRoot = useRef<HTMLDivElement>(null);
    const theme = useCodeTheme();
    const [keysHelp, setKeysHelp] = useState(false);
    const sessionIds = (code.history.rows ?? []).map((row) => row.id);
    const pane = usePolarPane();
    const step = (direction: 1 | -1) => () => {
        const next = neighborSession(sessionIds, code.selected, direction);
        if (next === null) return false;
        code.open(next);
    };
    // Of several on screen, the keys are for the one being used.
    const listening = fullPage && (pane?.focused ?? true);
    useCodeKeys(keysRoot, listening && !pane, {
        "code.newSession": () => code.open(null),
        "code.nextSession": step(1),
        "code.previousSession": step(-1),
        "code.toggleHistory": () => (onToggleHistory ?? onHistory)()
    });
    useCodeKeys(keysRoot, listening, { "code.help": () => setKeysHelp(true) });
    const frame = (children: ReactNode) => (
        <div ref={keysRoot} data-code-theme={theme} className="contents">
            {children}
            {keysHelp ? <ShortcutsDialog app="code" open onOpenChange={setKeysHelp} /> : null}
        </div>
    );
    const opensOn = pane?.tab.target;
    const picks = useCodeChoices(
        canStart,
        pane ? { repo: opensOn?.kind === "new" ? (opensOn.repo ?? null) : null } : null
    );
    // The new task's words: Chat's draft while both are a new conversation,
    // else this view's own, so a suggested prompt can fill either.
    const [ownDraft, setOwnDraft] = useState("");
    const typed: PolarSharedDraft = draft ?? { value: ownDraft, set: setOwnDraft };
    const moment = usePhraseMoment();
    const promptKeys = greeting.pickCodePrompts({ seed: moment?.seed ?? 0 });
    const [baseRef, setBaseRef] = useState("");
    // The words a task was started with, for the session they started: they are
    // stored on it only once the agent is up, and until then its thread would
    // otherwise open empty.
    const [opening, setOpening] = useState<{ id: string; text: string } | null>(null);
    // A voice call, kept here so it follows the person from session to session.
    const [call, setCall] = useState<CodeCall | null>(null);
    useEffect(() => {
        if (!code.selected) setCall(null);
    }, [code.selected]);
    // A realtime link ends with the call, or when the call goes back to standard voice.
    const realtime = call?.realtime ?? null;
    useEffect(() => () => realtime?.close(), [realtime]);
    const started = (id: string, text: string) => {
        setOpening({ id, text });
        code.open(id);
        code.refresh();
    };

    if (code.selected)
        return frame(
            <CodeThread
                key={code.selected}
                keysRoot={keysRoot}
                onKeysHelp={() => setKeysHelp(true)}
                sessionId={code.selected}
                firstPrompt={opening?.id === code.selected ? opening.text : null}
                canPrompt={canStart}
                fullPage={fullPage}
                voiceKit={voiceKit}
                providers={providers}
                call={call}
                onCall={setCall}
                onOpen={code.open}
                onNew={() => code.open(null)}
                onHistory={onHistory}
                onRename={code.history.rename}
            />
        );

    const composer = (
        <CodeStart
            draft={typed}
            keysRoot={keysRoot}
            fullPage={fullPage}
            canStart={canStart}
            pending={code.access === null}
            choices={picks.choices}
            choicesError={picks.error}
            repoId={picks.repoId}
            onRepo={(id) => {
                // A branch belongs to the repository it was picked in.
                if (id !== picks.repoId) setBaseRef("");
                picks.setRepoId(id);
            }}
            onRefresh={picks.load}
            refreshing={picks.refreshing}
            baseRef={baseRef}
            onBaseRef={setBaseRef}
            pick={picks.pick}
            onPick={picks.setPick}
            persona={picks.persona}
            onPersona={picks.setPersona}
            voiceKit={voiceKit}
            providers={providers}
            onStarted={started}
            onPolarTask={onPolarTask}
            onHistory={onHistory}
        />
    );
    if (fullPage)
        return frame(
            <PolarWelcome avatar={avatar} title={t("code.heading")}>
                {composer}
                {canStart ? (
                    <Suggestions>
                        {promptKeys.map((key) => (
                            <Suggestion
                                key={key}
                                suggestion={t(`code.prompts.${key}` as "code.prompts.fixBug")}
                                onClick={(text) => typed.set(text)}
                            />
                        ))}
                    </Suggestions>
                ) : null}
            </PolarWelcome>
        );
    return frame(
        <PolarThreadFrame fullPage={false} dock={composer}>
            <ConversationEmptyState icon={avatar} description={t("code.heading")} />
        </PolarThreadFrame>
    );
}

/** Puts the cursor in a composer, at the end of what is written. */
function focusInput(id: string): void {
    const box = document.getElementById(id);
    if (!(box instanceof HTMLTextAreaElement)) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
}

/** A voice call open on Code: what it says first when it moved to a session. */
interface CodeCall {
    readonly greeting: string | null;
    /** Replies it was waiting for when it moved. */
    readonly watching: readonly VoiceWatch[];
    /** Realtime voice, kept here so showing another session does not drop it. */
    readonly realtime?: RealtimeLink | null;
}

/** Code's commands in the composer that starts a task. */
const START_COMMANDS = codeCommands.codeCommandsFor("start", null);

const DOT: Record<PolarCodeRow["state"], string> = {
    queued: "bg-muted-foreground/50",
    starting: "bg-muted-foreground",
    working: "bg-violet-400 motion-safe:animate-pulse",
    waiting: "bg-warning",
    idle: "bg-success",
    stopped: "bg-muted-foreground/50",
    failed: "bg-danger"
};

export function StateDot({ state }: { state: PolarCodeRow["state"] }) {
    return <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT[state])} />;
}

type Choices = PolarCodeChoices;

/** A notice under the composer: a hint, or an error that says what went wrong. */
function Notice({ error, children }: { error?: boolean; children: ReactNode }) {
    return (
        <p
            role={error ? "alert" : undefined}
            className={cn(
                "flex min-w-0 items-start gap-1.5 px-1 text-xs",
                error ? "text-danger-ink" : "text-muted-foreground"
            )}
        >
            {error ? <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : null}
            <span className="min-w-0 break-words">{children}</span>
        </p>
    );
}

/** The provider refused the account the agent signs in with: which one, and
 *  where to link it again. Every turn fails until it is. */
export function SignInRefusedNotice({ account }: { account: string | null }) {
    const t = useTranslations("polar");
    return (
        <Notice error>
            {account ? t("code.signInRefused", { account }) : t("code.signInRefusedUnnamed")}{" "}
            <Button asChild size="sm" variant="outline" className="ms-1 align-middle">
                <Link href="/polar/settings/providers">{t("code.linkAgain")}</Link>
            </Button>
        </Notice>
    );
}

/** The agent's tool is asking to sign in on its own screen. */
export function SignInNeededNotice({ agent }: { agent: string }) {
    const t = useTranslations("polar");
    return (
        <Notice error>
            {t("code.signInNeeded", { agent })}{" "}
            <Button asChild size="sm" variant="outline" className="ms-1 align-middle">
                <Link href="/polar/settings/providers">{t("code.connectAccount")}</Link>
            </Button>
        </Notice>
    );
}

/** Chat's composer as Code takes it: the same files (copied into the session's
 *  working directory) and the same microphone. A voice call needs a session to
 *  talk to, so a task that has not started says so on the button. */
function useCodeComposerParts(
    busy: boolean,
    call: { readonly disabled: boolean; readonly onOpen: () => void } | null = null,
    refusal: string | null = null
) {
    const t = useTranslations("polar");
    const [notice, setNotice] = useState<VoiceNotice | null>(null);
    const uploads = usePolarUploads("session");
    return {
        notice,
        setNotice,
        uploads,
        attach: {
            files: uploads.files,
            error: uploads.error,
            accept: POLAR_ATTACHMENT_TYPES,
            disabled: busy || uploads.files.length >= POLAR_ATTACHMENT_MOST,
            onFiles: uploads.add,
            onFailed: uploads.setError,
            onRemove: uploads.remove,
            onRetry: uploads.retry,
            takesDrops: true
        },
        voiceMode: call ?? { refusal: refusal ?? t("code.voiceNeedsSession") }
    };
}

/** Chat's providers, kept to Polar's own list when it must keep to it. */
function narrowProviders(
    providers: ModelSelectorProvider[] | null,
    policy: EnginePolicy | null
): ModelSelectorProvider[] | null {
    if (!providers || !policy || policy.modelPolicy !== "required" || policy.models.length === 0) {
        return providers;
    }
    return providers
        .map((provider) => ({
            ...provider,
            models: provider.models.filter((model) =>
                policy.models.some(
                    (entry) => entry.provider === model.provider && entry.model === model.model
                )
            )
        }))
        .filter((provider) => provider.models.length > 0);
}

/** A new task: Chat's composer, with one model picker where Chat has its own. */
function CodeStart({
    draft,
    keysRoot,
    fullPage,
    canStart,
    pending,
    choices,
    choicesError,
    repoId,
    onRepo,
    onRefresh,
    refreshing,
    baseRef,
    onBaseRef,
    pick: picked,
    onPick,
    persona: personaId,
    onPersona,
    voiceKit,
    providers,
    onStarted,
    onPolarTask,
    onHistory
}: {
    canStart: boolean;
    pending: boolean;
    choices: Choices | null;
    choicesError: string | null;
    repoId: string;
    onRepo: (id: string) => void;
    onRefresh: () => void;
    refreshing: boolean;
    baseRef: string;
    onBaseRef: (branch: string) => void;
    pick: CodePick | null;
    onPick: (pick: CodePick) => void;
    persona: string | null;
    onPersona: (id: string | null) => void;
    voiceKit: PolarVoiceKit;
    /** Chat's own list of providers and models, for an agent that takes one. */
    providers: ModelSelectorProvider[] | null;
    onStarted: (id: string, text: string) => void;
    onPolarTask: (task: PolarTask) => void;
    onHistory: () => void;
    draft: PolarSharedDraft | null;
    /** The Code view, where its keys are listened for. */
    keysRoot: RefObject<HTMLDivElement | null>;
    fullPage: boolean;
}) {
    const t = useTranslations("polar");
    const router = useRouter();
    const configToast = useToast();
    const inputId = useId();
    const pane = usePolarPane();
    // Chat's draft when there is one to share, so text typed before switching
    // between Chat and Code is still there after.
    const [ownPrompt, setOwnPrompt] = useState("");
    const prompt = draft ? draft.value : ownPrompt;
    const setPrompt = draft ? draft.set : setOwnPrompt;
    const [modelOpen, setModelOpen] = useState(false);
    useCodeKeys(keysRoot, fullPage && (pane?.focused ?? true), {
        "code.focusComposer": () => focusInput(inputId),
        "code.commands": () => {
            setPrompt("/");
            focusInput(inputId);
        },
        "code.modelPicker": () => {
            if (!canStart) return false;
            setModelOpen(true);
        }
    });
    // The engine for this task only; null follows the person's setting.
    const [engine, setEngine] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [gap, setGap] = useState<GithubAppGap | null>(null);
    // A repository picked from GitHub that could not be set up, and what kept it.
    const [repoGap, setRepoGap] = useState<{ id: string; gap: GithubAppGap } | null>(null);
    const [connecting, setConnecting] = useState(false);
    // The GitHub repository being connected, named on the chip meanwhile.
    const [pendingRepo, setPendingRepo] = useState<string | null>(null);
    const [busy, startTransition] = useTransition();
    const parts = useCodeComposerParts(busy);
    // Full access until the stored pick is read: the server render has no storage.
    const [mode, setMode] = useState<core.SessionPermissionMode>("full");
    useEffect(() => setMode(readPermissionMode(readStored(PERMISSION_MODE_KEY))), []);
    // Never remembered: a task that merges by itself is chosen each time.
    const [finish, setFinish] = useState<FinishMode | null>(null);
    const chooseMode = (next: core.SessionPermissionMode) => {
        setMode(next);
        writeStored(PERMISSION_MODE_KEY, next);
    };
    // Terminal or Chat, picked last; read after mount for the same reason.
    const [surface, setSurface] = useState<acpProviders.SessionSurface>("terminal");
    useEffect(() => setSurface(acpProviders.readSurface(readStored(SURFACE_KEY))), []);
    const chooseSurface = (next: acpProviders.SessionSurface) => {
        setSurface(next);
        writeStored(SURFACE_KEY, next);
    };
    // Where the task runs: Polaris, or one of the person's own computers. The
    // stored pick counts only while that computer is still listed and online.
    const computers = useCodeComputers(canStart);
    const [placePick, setPlacePick] = useState<string | null>(null);
    useEffect(() => setPlacePick(readStored(CODE_PLACE_KEY) || null), []);
    const choosePlace = (next: string | null) => {
        setPlacePick(next);
        writeStored(CODE_PLACE_KEY, next ?? "");
    };
    const computerId =
        placePick && computers?.some((computer) => computer.id === placePick && computer.online)
            ? placePick
            : null;
    // A folder on this computer, inside the desktop app paired here. It counts
    // only while the task runs on this computer, and picking one moves it there.
    const thisComputer = useThisComputer();
    const here = thisComputer.computer;
    const hereOnline = Boolean(
        here && computers?.some((computer) => computer.id === here.runnerId && computer.online)
    );
    const [folderPick, setFolderPick] = useState<string | null>(null);
    const chooseFolder = (next: string | null) => {
        setFolderPick(next);
        if (next && here) choosePlace(here.runnerId);
    };
    // How hard the tool thinks, for one with an effort flag: the level picked
    // last, read after mount for the same reason as the mode.
    const [effort, setEffort] = useState<core.AgentEffortLevel | null>(null);
    // The environment this task runs in; Automatic is the repository's, else
    // the person's default, as the server resolves it.
    const environments = useCodeEnvironments(canStart);
    const [environmentPick, setEnvironmentPick] = useState<string>(AUTO_ENVIRONMENT);
    const savedMachines = useSavedMachines(canStart);
    const [machinePick, setMachinePick] = useState<string>(STANDARD_MACHINE);
    useEffect(() => setEffort(readCodeEffort(readStored(CODE_EFFORT_KEY))), []);
    const chooseEffort = (next: core.AgentEffortLevel) => {
        setEffort(next);
        writeStored(CODE_EFFORT_KEY, next);
    };
    // What the task starts from besides the words: an issue of the repository
    // (dropped when the repository changes) and one of the person's skills.
    const [extraRepoIds, setExtraRepoIds] = useState<readonly string[]>([]);
    const [issuePick, setIssue] = useState<{ repoId: string; issue: PickedIssue } | null>(null);
    const issue = issuePick?.repoId === repoId ? issuePick.issue : null;
    const [skill, setSkill] = useState<string | null>(null);
    const { commands: own, enigma } = usePolarCommands();
    // What was just sent, shown at once as the first message of the session
    // while the machine for it comes up, rather than a composer that only
    // grays out for the minute that can take.
    const [sent, setSent] = useState<string | null>(null);

    // The sources: the person's accounts and keys from the server, and Polar's
    // own keys from the chat's list (an API key already listed is not twice).
    const workspace = repoId === NO_REPO;
    const polarSources = useMemo(
        () =>
            polarSourcesFor(
                narrowProviders(providers, choices?.code?.polarPolicy ?? null) ?? [],
                choices?.code?.sources ?? []
            ),
        [providers, choices]
    );
    const sources: CodeSource[] | null = choices
        ? [...(choices.code?.sources ?? []), ...polarSources]
        : null;
    const persona = choices?.code?.personas.find((entry) => entry.id === personaId) ?? null;
    const current = picked ?? AUTOMATIC_PICK;
    const auto = isAutomaticPick(current);
    const source = auto ? null : (sources?.find((entry) => entry.key === current.source) ?? null);
    // A session is needed for anything Polar's chat cannot take: an issue, a
    // skill, files, or one of the person's agents.
    const needsSession =
        issue !== null || skill !== null || persona !== null || parts.uploads.ids.length > 0;
    // Automatic with a session runs on the first model of Polar's keys.
    const first = auto && needsSession ? (polarSources[0] ?? null) : null;
    const runOn = source ?? first;
    const runModel = source
        ? { provider: current.provider, model: current.model }
        : first
          ? { provider: first.models[0]?.provider ?? "", model: first.models[0]?.model ?? null }
          : null;
    const resolved = runOn
        ? resolveCodeEngine(runOn, runModel, { needsSession })
        : auto && sources !== null && polarSources.length > 0
          ? { cli: POLAR_RUNTIME, accountId: null, useMachineLogin: false, modelChoice: null }
          : null;
    const polar = resolved?.cli === POLAR_RUNTIME;
    const localFolder =
        !polar && hereOnline && here && computerId === here.runnerId ? folderPick : null;
    // This task's engine override, when one is picked and can run the model;
    // the server resolves it again with the person's own setting.
    const engineOverride =
        runOn && !polar && engine
            ? (engineOptions(
                  runOn,
                  KNOWN_ENGINES,
                  null,
                  undefined,
                  placeOf(codePlaceTarget(computers, computerId)).place,
                  computers?.find((entry) => entry.id === computerId)?.native ?? false
              ).find((option) => option.id === engine && option.disabled === null)?.id ?? null)
            : null;
    const tool =
        resolved && !polar
            ? engineOverride && engineOverride !== NATIVE_ENGINE
                ? engineOverride
                : resolved.cli
            : null;
    // Again after a send: the next session gets a spare of its own. Only a task
    // in Polaris's own container runs in one, and only a connected repository
    // can be fetched before it is sent.
    useSpareWarmup(
        sent === null,
        tool && !computerId && !localFolder && (workspace || (repoId && !githubRepoOf(repoId)))
            ? {
                  repoId: workspace ? null : repoId,
                  baseRef: workspace ? "" : baseRef.trim(),
                  cli: tool
              }
            : null
    );
    // Only a tool whose questions are answered from here is given a mode.
    const asksMode = tool !== null && core.takesPermissionMode(tool);
    const offersChat =
        tool !== null && acpProviders.chatAvailable(tool, computerId ? "computer" : "local");
    const model: ModelChoice | null = polar
        ? auto
            ? automaticChoice()
            : runOn && runModel?.model
              ? {
                    kind: "language",
                    provider: runOn.polarProvider ?? runModel.provider,
                    model: runModel.model,
                    intelligence: "balanced",
                    payer: runOn.payer
                }
              : null
        : null;
    const fetchedName = useRepoName(repoId, choices?.repos ?? []);
    const repoName = choices?.repos.find((repo) => repo.id === repoId)?.name ?? fetchedName;
    const keptAs = draft ? null : pane ? newDraftKey("code", pane.tab.id) : "code-new";
    // Shared words carry Chat's references; a box of its own keeps its own.
    const [keptMentions, setKeptMentions] = useDraftMentions(
        keptAs,
        prompt,
        setPrompt
    );
    useKeptDraft(keptAs, prompt, setPrompt);
    const slash = useCodeSlash({
        menu: {
            slashGroups: START_SLASH_GROUPS,
            atGroups: MENTION_GROUPS,
            mentions: draft?.mentions ?? keptMentions,
            onMentions: draft?.setMentions ?? setKeptMentions,
            scope: {
                repository: workspace || localFolder ? "" : (repoName ?? ""),
                branch: baseRef.trim()
            },
            surface: polar ? "chat" : "session"
        },
        value: prompt,
        onValueChange: setPrompt,
        skills: choices?.skills ?? [],
        own,
        onSkill: setSkill,
        place: "start",
        commands: START_COMMANDS,
        enigma: enigma.code,
        onCommand: (command, rest) => {
            setPrompt("");
            if (command === "goal") return startGoal(rest);
            if (command === "help") return setPrompt("/");
            if (command === "resume") return onHistory();
            if (command === "model") return setModelOpen(true);
            if (command === "hooks")
                return settingsPath.openFromChat((href) => router.push(href), "hooks");
            if (command === "config") {
                return void runConfigCommand(rest, t as never).then((done) =>
                    done.kind === "open"
                        ? settingsPath.openFromChat((href) => router.push(href), "agents")
                        : configToast.show({ title: done.text })
                );
            }
            if (command === "clear") {
                setIssue(null);
                setSkill(null);
                parts.uploads.clear();
            }
        }
    });
    const noModel = choices !== null && providers !== null && resolved === null;
    const ready =
        canStart &&
        choices !== null &&
        resolved !== null &&
        (!polar || model !== null) &&
        (!polar || workspace || repoName !== null) &&
        !parts.uploads.uploading &&
        !parts.uploads.failed &&
        // An agent can start from the issue alone; Polar answers words.
        (prompt.trim().length > 0 || (!polar && issue !== null));

    /** `/goal` at the start: the condition becomes the task, and the goal is
     *  kept on the session from its creation. */
    const startGoal = (rest: string) => {
        const asked = goals.parseGoalCommand(rest);
        if (asked.kind === "too_long")
            return setError(t("goal.tooLong", { max: goals.GOAL_CONDITION_MAX }));
        if (asked.kind !== "set") return setError(t("goal.none"));
        // A task Polar answers itself has no session to keep a goal on.
        if (polar) {
            setPrompt(`/goal ${asked.condition}`);
            return setError(t("code.goalFailed"));
        }
        submit(asked.condition);
    };

    const submit = (goal: string | null = null) => {
        if (goal === null && slash.run(prompt)) return;
        if (!ready || busy) return;
        if (polar && model) {
            const text = slash.expand(prompt.trim());
            setPrompt("");
            onPolarTask({
                text,
                ...(slash.mentions.length > 0 ? { mentions: slash.mentions } : {}),
                choice: model,
                // "No repository" is a Code task too, said as one: as no task at
                // all it read as a plain chat, and the model chose a repository.
                code: workspace
                    ? { repo: null, branch: "" }
                    : repoName
                      ? { repo: repoName, branch: baseRef.trim() }
                      : null
            });
            return;
        }
        if (!tool || !runOn) return;
        setError(null);
        setGap(null);
        const text = goal ?? slash.expand(prompt.trim());
        const started = { issue, skill };
        setSent(text || (issue ? `#${issue.number} ${issue.title}` : ""));
        setPrompt("");
        // Back into the composer when the session was not created, so nothing
        // typed is lost to a failure.
        const restore = () => {
            setSent(null);
            setPrompt((current) => current || (goal ? `/goal ${text}` : text));
        };
        startTransition(() => {
            void runAction(
                () =>
                    postCode<{ id?: string; error?: string; githubGap?: GithubAppGap }>(
                        "/api/polar/code/start",
                        {
                            // A folder on this computer is the checkout itself.
                            repoId: workspace || localFolder ? null : repoId,
                            extraRepoIds:
                                workspace || localFolder || computerId
                                    ? []
                                    : extraRepoIds.filter((id) => id !== repoId),
                            title: titleFromPrompt(
                                text || (issue ? `#${issue.number} ${issue.title}` : "")
                            ),
                            // The source and model; the server resolves the
                            // engine again from this person's own sources.
                            pick: {
                                source: runOn.key,
                                provider: runModel?.provider ?? "",
                                model: runModel?.model ?? null
                            },
                            // This task's engine, honored only where it can run the pick.
                            engine: engineOverride,
                            // One of the person's own agents: its instructions
                            // lead the task (`polarCodeStart`).
                            agentId: persona?.id ?? null,
                            attachments: parts.uploads.ids,
                            ...placeOf(codePlaceTarget(computers, computerId)),
                            localFolder: localFolder ?? "",
                            // Only a task in Polaris's own container takes one.
                            environmentId:
                                computerId || localFolder
                                    ? null
                                    : environmentField(environmentPick),
                            savedMachineId:
                                polar || computerId || localFolder || machinePick === STANDARD_MACHINE
                                    ? null
                                    : machinePick,
                            sharedHome: false,
                            baseRef: workspace || localFolder ? "" : baseRef.trim(),
                            prompt: text,
                            mentions: slash.mentions,
                            taskId: null,
                            unattended: null,
                            permissionMode: asksMode ? mode : null,
                            surface: offersChat ? surface : "terminal",
                            effort: tool && core.agentEffortLevels(tool).length > 0 ? effort : null,
                            issueNumber:
                                workspace || localFolder ? null : (started.issue?.number ?? null),
                            skill: started.skill,
                            // Code in Polar is the harness's work: Enigma on, the
                            // rest following the repository and the instance.
                            enigma: { enabled: true },
                            goal,
                            finish: workspace || localFolder ? null : finish
                        }
                    ),
                setError
            ).then((result) => {
                if (!result?.id) restore();
                if (!result) return;
                // Created but not started still opens: the reason is on it.
                if (result.id) {
                    setSent(null);
                    setIssue(null);
                    setSkill(null);
                    parts.uploads.clear();
                    onStarted(result.id, text);
                }
                if (result.githubGap) setGap(result.githubGap);
                else if (result.error) setError(result.error);
            });
        });
    };

    // A repository the person reaches on GitHub but has not used here yet is
    // set up the moment it is picked, so the branch chip and the start see an
    // ordinary one (`polarCodeConnectRepo`).
    const chooseRepo = (id: string) => {
        const fullName = githubRepoOf(id);
        if (!fullName) return onRepo(id);
        setError(null);
        setRepoGap(null);
        setConnecting(true);
        setPendingRepo(id);
        void runAction(
            () =>
                postCode<{ id?: string; error?: string; githubGap?: GithubAppGap }>(REPOS_ROUTE, {
                    fullName
                }),
            setError
        )
            .then((result) => {
                if (result?.id) {
                    const name = knownRepoName(id);
                    if (name) rememberRepoName(result.id, name);
                    onRepo(result.id);
                    onRefresh();
                } else if (result?.githubGap) setRepoGap({ id, gap: result.githubGap });
                else if (result?.error) setError(result.error);
            })
            .finally(() => {
                setConnecting(false);
                setPendingRepo(null);
            });
    };

    const shownError = error ?? choicesError;
    return (
        <div
            className="flex min-w-0 flex-col gap-2"
            aria-busy={pending || sent !== null || undefined}
        >
            {sent !== null ? (
                <div className="flex min-w-0 flex-col gap-3 pb-2">
                    <Message from="user">
                        <MessageContent from="user">
                            <p className="whitespace-pre-wrap">{sent}</p>
                        </MessageContent>
                    </Message>
                    <div
                        role="status"
                        className="flex items-center gap-2 text-xs text-muted-foreground"
                    >
                        <ThinkingOrb state="solving" size={20} decorative />
                        <Shimmer>
                            <BusyVerb />
                        </Shimmer>
                    </div>
                </div>
            ) : null}
            <div className="relative">
                {slash.list}
                <PolarComposer
                    textareaProps={slash.textareaProps}
                    marks={slash.marks}
                    header={slash.fields}
                    kit={voiceKit}
                    dictation
                    notice={parts.notice}
                    onNotice={parts.setNotice}
                    inputId={inputId}
                    label={t("code.promptLabel")}
                    value={prompt}
                    onValueChange={setPrompt}
                    placeholder={t("code.placeholder")}
                    disabled={!canStart || busy}
                    maxLength={PROMPT_MAX}
                    onSubmit={() => submit()}
                    sendable={!polar && issue !== null}
                    picker={
                        canStart || pending ? (
                            <>
                                <CodeModelPicker
                                    sources={sources}
                                    problems={choices?.code?.problems ?? null}
                                    value={current}
                                    onChange={onPick}
                                    automatic={polarSources.length > 0}
                                    disabled={busy || pending}
                                    open={modelOpen}
                                    onOpenChange={setModelOpen}
                                    effort={tool ? codeEffort(tool, effort, chooseEffort, t) : null}
                                />
                                <CodeStartOptions
                                    mode={asksMode ? { value: mode, onChange: chooseMode } : null}
                                    finish={
                                        !polar && !workspace && !localFolder
                                            ? { value: finish, onChange: setFinish }
                                            : null
                                    }
                                    surface={
                                        offersChat
                                            ? { value: surface, onChange: chooseSurface }
                                            : null
                                    }
                                    engine={
                                        tool && runOn
                                            ? {
                                                  source: runOn,
                                                  value: engineOverride,
                                                  onChange: setEngine
                                              }
                                            : null
                                    }
                                    place={
                                        !polar
                                            ? {
                                                  computers,
                                                  value: computerId,
                                                  onChange: choosePlace
                                              }
                                            : null
                                    }
                                    disabled={busy || pending}
                                />
                            </>
                        ) : null
                    }
                    attach={parts.attach}
                    voiceMode={parts.voiceMode}
                    submit={{
                        busy: false,
                        disabled: !ready || busy,
                        sendLabel: polar ? t("actions.send") : t("code.start"),
                        stopLabel: t("code.start"),
                        onStop: () => undefined
                    }}
                />
            </div>
            {/* Drawn from the first paint, switched off until access and the
                choices are read, so nothing under the composer moves when they
                land (test/polar/code-start-layout.test.tsx). */}
            {canStart || pending ? (
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-1">
                    <CodeWhereChip
                        choices={choices}
                        repoId={repoId}
                        onRepo={chooseRepo}
                        onRefresh={onRefresh}
                        refreshing={refreshing}
                        branch={baseRef}
                        onBranch={onBaseRef}
                        disabled={busy || pending || connecting}
                        pendingRepo={connecting ? pendingRepo : null}
                    />
                    {repoId && repoId !== NO_REPO && !computerId && !localFolder ? (
                        <CodeExtraRepos
                            repos={(choices?.repos ?? []).filter(
                                (repo) => repo.id !== repoId && !githubRepoOf(repo.id)
                            )}
                            value={extraRepoIds}
                            onChange={setExtraRepoIds}
                            disabled={busy || pending}
                        />
                    ) : null}
                    {!polar && !computerId && !localFolder ? (
                        <CodeEnvironmentPicker
                            environments={environments}
                            value={environmentPick}
                            onChange={setEnvironmentPick}
                            repository={repoId === NO_REPO ? null : (repoName ?? null)}
                            disabled={busy || pending}
                        />
                    ) : null}
                    {!polar && !computerId && !localFolder ? (
                        <SavedMachinePicker
                            saved={savedMachines}
                            value={machinePick}
                            onChange={setMachinePick}
                            disabled={busy || pending}
                        />
                    ) : null}
                    {repoId !== NO_REPO ? (
                        <CodeIssueChip
                            repoId={repoId}
                            issue={issue}
                            onIssue={(next) => setIssue(next ? { repoId, issue: next } : null)}
                            disabled={busy || repoId === ""}
                        />
                    ) : null}
                    {!polar && here && hereOnline ? (
                        <CodeFolderChip
                            computer={here}
                            value={localFolder}
                            onChange={chooseFolder}
                            onPick={thisComputer.pick}
                            disabled={busy || pending}
                        />
                    ) : null}
                    {/* A skill is picked with "/" in the box; once picked it shows
                        here only to say so and to be removed. */}
                    {skill !== null ? (
                        <CodeSkillTag
                            skill={skill}
                            onClear={() => setSkill(null)}
                            disabled={busy}
                        />
                    ) : null}
                    {(choices?.code?.personas.length ?? 0) > 0 ? (
                        <CodePersonaChip
                            personas={choices?.code?.personas ?? []}
                            persona={persona?.id ?? null}
                            onPersona={(id) => {
                                onPersona(id);
                                // An agent set up on a model opens on it.
                                const chosen = choices?.code?.personas.find(
                                    (entry) => entry.id === id
                                );
                                if (chosen?.pick) onPick(chosen.pick);
                            }}
                            disabled={busy}
                        />
                    ) : null}
                </div>
            ) : null}
            {!canStart && !pending ? <Notice>{t("code.readOnly")}</Notice> : null}
            {noModel ? (
                <Notice>
                    {t("code.noModel")}{" "}
                    <Link href="/polar/settings/providers" className="text-primary hover:underline">
                        {t("code.addKey")}
                    </Link>
                </Notice>
            ) : null}
            {choices !== null && choices.repos.length === 0 ? (
                <Notice>
                    {choices.githubConnected === false ? (
                        <>
                            {t("code.noGithub")}{" "}
                            <Link
                                href="/account/connections"
                                className="text-primary hover:underline"
                            >
                                {t("code.connectGithub")}
                            </Link>
                        </>
                    ) : (
                        <>
                            {t("code.noRepos")}{" "}
                            {choices.installUrl ? (
                                <a
                                    href={choices.installUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary hover:underline"
                                >
                                    {t("code.addRepos")}
                                </a>
                            ) : null}
                        </>
                    )}
                </Notice>
            ) : null}
            {repoGap ? (
                <GithubAppGapNotice
                    gap={repoGap.gap}
                    onCheckAgain={() => chooseRepo(repoGap.id)}
                    checking={connecting}
                />
            ) : null}
            {gap ? (
                <GithubAppGapNotice gap={gap} onCheckAgain={() => submit()} checking={busy} />
            ) : null}
            {shownError ? <Notice error>{shownError}</Notice> : null}
        </div>
    );
}

/** One session, followed while it runs, drawn as a chat thread. */
function CodeThread({
    keysRoot,
    onKeysHelp,
    sessionId,
    firstPrompt,
    canPrompt,
    fullPage,
    voiceKit,
    providers,
    onOpen,
    onNew,
    onHistory,
    onRename,
    call,
    onCall
}: {
    sessionId: string;
    /** What the task was started with here, shown until the session has it. */
    firstPrompt: string | null;
    canPrompt: boolean;
    fullPage: boolean;
    voiceKit: PolarVoiceKit;
    /** Chat's providers and models, for a command saved from a message. */
    providers: ModelSelectorProvider[] | null;
    /** Open another session in this thread's place: the one a stopped session
     *  is continued in. */
    onOpen: (sessionId: string) => void;
    /** Leaves for a new task, for "/new"; the session carries on. */
    onNew: () => void;
    /** Shows the history, for "/resume". */
    onHistory: () => void;
    /** Renames the session, for "/rename"; false when it was not renamed. */
    onRename: (sessionId: string, title: string) => Promise<boolean>;
    /** The voice call open on Code, or null. */
    call: CodeCall | null;
    onCall: (call: CodeCall | null) => void;
    /** The Code view, where its keys are listened for. */
    keysRoot: RefObject<HTMLDivElement | null>;
    /** Opens the keyboard shortcuts. */
    onKeysHelp: () => void;
}) {
    const t = useTranslations("polar");
    const router = useRouter();
    const workflowSettings = useWorkflowSettings();
    const inputId = useId();
    const pane = usePolarPane();
    const [modelOpen, setModelOpen] = useState(false);
    // Undefined while the first answer is on its way; null when it is not there.
    const [thread, setThread] = useState<PolarCodeThread | null | undefined>(() =>
        keptThread<PolarCodeThread>(sessionId)
    );
    // The files, the changes and the terminal, beside the thread.
    const [workspace, setSheet] = useState(false);
    // The pane the composer's "+" asked for, stamped so asking twice still moves it.
    const [workspacePane, setWorkspacePane] = useState<{ pane: WorkspacePane; at: number } | null>(
        null
    );
    /** Shows one of the session's panes: beside the thread in the workbench,
     *  in the sheet where the thread is alone. */
    const openPane = (view: WorkspacePane | null) => {
        if (pane)
            return pane.open(
                { kind: "view", sessionId, view: view ?? "changes" },
                { beside: true }
            );
        if (view) setWorkspacePane({ pane: view, at: Date.now() });
        setSheet(true);
    };
    const [failed, setFailed] = useState(false);
    const [reply, setReply] = useState("");
    // The "/context" card, open until closed.
    const [showContext, setShowContext] = useState(false);
    const { commands: own, enigma, saved: commandSaved } = usePolarCommands();
    // A message being saved as a command, open in the command form.
    const [commandDraft, setCommandDraft] = useState<CommandDraft | null>(null);
    const [error, setError] = useState<string | null>(null);
    // What a command answered that is not a failure: copied, goal cleared.
    const [info, setInfo] = useState<string | null>(null);
    // `/memory`: what the agent remembers of this session's repository.
    const [memoryOpen, setMemoryOpen] = useState(false);
    const [busy, startTransition] = useTransition();
    const [askRewind, rewindDialog] = useRewindDialog();
    // Elements picked in the preview, carried ahead of the next message.
    const [picks, setPicks] = useState<readonly Picked[]>([]);
    const takePick = useCallback(
        (element: Picked) => {
            setPicks((list) => [...list, element].slice(-PICKS_MAX));
            // What comes next is saying what to do with it.
            window.setTimeout(() => document.getElementById(inputId)?.focus(), 0);
        },
        [inputId]
    );
    // Picked in a preview that is a tab of its own.
    useEffect(() => onSessionPick(sessionId, takePick), [sessionId, takePick]);
    // A call talks to sessions the person may steer, through one that is up.
    const parts = useCodeComposerParts(
        busy,
        thread?.canManage && thread.session.live
            ? {
                  disabled: busy || call !== null,
                  onOpen: () => onCall({ greeting: null, watching: [] })
              }
            : null,
        // A stopped session takes a typed message, which starts it again; a
        // call needs it up first.
        thread && !thread.session.live ? t("code.voiceNeedsRestart") : null
    );
    // A marked-up picture of the session's browser joins the next message.
    const addFiles = parts.uploads.add;
    useEffect(() => onSessionFiles(sessionId, addFiles), [sessionId, addFiles]);
    const signal = useUnmountSignal();
    // The handed-over commands follow the CLI the session runs.
    const cli = thread?.view?.cli ?? null;
    const commands = useMemo(() => codeCommands.codeCommandsFor("thread", cli), [cli]);
    // A running session has its skill already; Code's commands and the
    // person's own apply.
    const [mentions, setMentions] = useDraftMentions(`code:${sessionId}`, reply, setReply);
    useKeptDraft(`code:${sessionId}`, reply, setReply);
    const slash = useCodeSlash({
        menu: {
            // The commands the agent reported and the checkout defines.
            slashGroups: ["agentCommands", ...START_SLASH_GROUPS],
            atGroups: MENTION_GROUPS,
            mentions,
            onMentions: setMentions,
            scope: { sessionId },
            surface: "session"
        },
        value: reply,
        onValueChange: setReply,
        skills: [],
        own,
        onSkill: null,
        place: "thread",
        commands,
        enigma: enigma.code,
        onCommand: (command, rest) => runCommand(command, rest)
    });
    // The suggested next message after a turn (`code-suggestion.tsx`).
    const suggestion = useCodeSuggestion({
        sessionId,
        thread,
        value: reply,
        onAccept: setReply,
        inputId,
        enabled: call === null
    });

    // How many pages back the person asked to see; every later read keeps it.
    const [pages, setPages] = useState(1);
    const read = useCallback(() => {
        readPoll<PolarCodeThread | null>(
            "/api/polar/code/thread",
            pages > 1 ? { sessionId, pages: String(pages) } : { sessionId },
            signal(),
            keptFetch
        )
            .then((answer) => {
                keepThread(sessionId, answer);
                setThread(answer);
                setFailed(false);
            })
            .catch(() => setFailed(true));
    }, [sessionId, signal, pages]);
    // Asking for more reads at once, not at the next poll.
    useEffect(() => {
        if (pages > 1) read();
    }, [pages, read]);

    // Behind another tab nothing is read; coming back reads at once.
    const shown = pane?.visible ?? true;
    const readOnce = useRef(false);
    useEffect(() => {
        if (!shown && readOnce.current) return;
        readOnce.current = true;
        read();
    }, [read, shown]);

    const live = thread?.session.live ?? false;
    const following = live && shown;
    useEffect(() => {
        if (!following) return;
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") read();
        }, THREAD_MS);
        return () => clearInterval(timer);
    }, [following, read]);
    // A conversation that could not be read is asked for again on its own: the
    // network coming back is not something to press a button about.
    const lost = failed && thread === undefined && shown;
    useEffect(() => {
        if (!lost) return;
        const timer = setInterval(read, THREAD_MS);
        window.addEventListener("online", read);
        return () => {
            clearInterval(timer);
            window.removeEventListener("online", read);
        };
    }, [lost, read]);
    // Told the moment the session changes - an answer stored, a step taken -
    // rather than on the next poll, which stays underneath as the fallback.
    // The agent's answer while it is written, drawn under the thread until the
    // stored message replaces it (`lib/agents/draft-frames`).
    const [draft, setDraft] = useState<drafts.Draft | null>(null);
    const onDraft = useCallback(
        (frame: drafts.DraftFrame) => setDraft((current) => drafts.applyDraftFrame(current, frame)),
        []
    );
    const scope = useSessionScope();
    useEffect(
        () => (following ? watchSession(sessionId, scope, read, onDraft) : undefined),
        [following, sessionId, scope, read, onDraft]
    );
    useEffect(() => setDraft(null), [sessionId]);
    const answers = useMemo(
        () =>
            (thread?.entries ?? [])
                .filter(
                    (entry) =>
                        entry.type === "message" && entry.role !== "user" && entry.role !== "system"
                )
                .map((entry) => entry.text),
        [thread]
    );
    useEffect(() => {
        if (!draft) return;
        if (!live) {
            setDraft(null);
            return;
        }
        if (!draft.ended) return;
        if (drafts.draftLanded(draft, answers)) {
            setDraft(null);
            return;
        }
        // Its row is on the way; one that never comes does not leave the
        // draft standing in for it.
        const timer = setTimeout(
            () => setDraft((current) => (current === draft ? null : current)),
            drafts.DRAFT_LINGER_MS
        );
        return () => clearTimeout(timer);
    }, [draft, answers, live]);
    // Opened from a notification's Reply: the cursor goes to the reply box
    // once the thread has drawn one.
    const drawn = Boolean(thread);
    useEffect(() => {
        if (!drawn || readStored(REPLY_TO_KEY, "session") !== sessionId) return;
        takeStored(REPLY_TO_KEY, "session");
        const frame = requestAnimationFrame(() => focusInput(inputId));
        return () => cancelAnimationFrame(frame);
    }, [drawn, sessionId, inputId]);

    // What was just sent, shown at once and until the thread carries a new
    // message from the person - counted, so a repeat of an earlier line is not
    // mistaken for this one.
    const said = thread?.entries.filter((entry) => entry.role === "user").length ?? 0;
    // `during`: sent while a turn ran, whose steps stay open under it.
    const [sent, setSent] = useState<{ text: string; said: number; during: boolean } | null>(null);
    const pending = sent !== null && said <= sent.said;
    useEffect(() => {
        if (sent !== null && !pending) setSent(null);
    }, [sent, pending]);

    const send = () => {
        if (slash.run(reply)) return;
        sendText(slash.expand(reply.trim()));
    };

    /** Sends a message, or with `goal` sets it as the session's goal, which
     *  sends it too; the files wait for the next message then. */
    const sendText = (text: string, { goal = false }: { goal?: boolean } = {}) => {
        if (!text || busy || parts.uploads.uploading || parts.uploads.failed) return;
        const attachments = parts.uploads.ids;
        // The picked elements go with a message, never with a goal.
        const carried = goal ? [] : picks;
        const prompt = carried.length > 0 ? `${pickedContext(carried)}\n\n${text}` : text;
        if (prompt.length > PROMPT_MAX) return setError(t("code.pick.tooLong"));
        setError(null);
        setInfo(null);
        setSent({
            text,
            said,
            during: thread?.session.live === true && thread.session.state === "working"
        });
        setReply("");
        if (carried.length > 0) setPicks([]);
        const clientKey = newClientKey();
        const message = { sessionId, text: prompt, attachments };
        startTransition(() => {
            void runAction(
                () =>
                    goal
                        ? postCode<{ error?: string; queued?: boolean; denied?: boolean; kept?: boolean }>("/api/polar/code/goal", {
                              action: "set",
                              sessionId,
                              condition: text
                          })
                        : postCode<{
                              error?: string;
                              queued?: boolean;
                              denied?: boolean;
                              kept?: boolean;
                          }>("/api/polar/code/prompt", {
                              ...message,
                              mentions: slash.mentions,
                              ...(onPhone() ? { clientKey } : {})
                          }).catch(async (error: unknown): Promise<{ error?: string; queued?: boolean; denied?: boolean; kept?: boolean }> => {
                              // No network: it waits here and goes once it returns.
                              const away =
                                  error instanceof TypeError ||
                                  /answered 50[234]$/.test(String((error as Error)?.message));
                              const kept =
                                  away &&
                                  onPhone() &&
                                  (await keepPrompt(clientKey, {
                                      ...message,
                                      mentions: slash.mentions
                                  }));
                              if (!kept) throw error;
                              return { kept: true };
                          }),
                setError
            ).then((result) => {
                // Refused: the message goes back where it was typed.
                if (!result || result.error) {
                    setSent(null);
                    // Something typed since then stays: both are kept.
                    const refused = goal ? `/goal ${text}` : text;
                    setReply((typed) => (typed ? `${refused}\n\n${typed}` : refused));
                    if (carried.length > 0) setPicks(carried);
                    if (result?.error) setError(result.error);
                    return;
                }
                if ("kept" in result && result.kept) {
                    setSent(null);
                    return parts.uploads.clear();
                }
                // Mid-turn it waits in the queue, drawn there rather than as
                // a message the agent already has.
                if (result.queued) setSent(null);
                // It answered the agent's open request instead: say so, as
                // that request's card is gone.
                if ("denied" in result && result.denied)
                    setInfo(t("code.permission.deniedByMessage"));
                if (!goal) parts.uploads.clear();
                read();
            });
        });
    };

    const clearGoal = () => {
        setError(null);
        startTransition(() => {
            void runAction(
                () =>
                    postCode<{ error?: string }>("/api/polar/code/goal", {
                        action: "clear",
                        sessionId
                    }),
                setError
            ).then((result) => {
                if (!result || result.error)
                    return setError(result?.error ?? t("goal.clearFailed"));
                setInfo(t("goal.cleared"));
                read();
            });
        });
    };

    /** `/goal`: shown by its bar, cleared, or set and sent as the next turn. */
    const goalCommand = (rest: string) => {
        const asked = goals.parseGoalCommand(rest);
        if (asked.kind === "too_long")
            return setError(t("goal.tooLong", { max: goals.GOAL_CONDITION_MAX }));
        if (asked.kind === "set") return sendText(asked.condition, { goal: true });
        if (!thread?.goal) return setInfo(t("goal.none"));
        if (asked.kind === "clear") return clearGoal();
        // The bar already shows it; say where it stands in words too.
        setInfo(`${t(`goal.state.${goalStateKey(thread.goal)}`)}: ${thread.goal.condition}`);
    };

    /** `/copy [N]`: the Nth newest answer from the agent, to the clipboard. */
    const copyAnswer = (rest: string) => {
        const index = codeCommands.copyIndex(rest);
        const answers = (thread?.entries ?? []).filter(
            (entry) => entry.type === "message" && entry.role === "agent" && entry.text.trim()
        );
        const answer = index === null ? undefined : answers.at(-index);
        if (!answer) return setError(t("slash.code.copyNone"));
        void writeClipboardText(answer.text)
            .then(() => setInfo(t("slash.code.copied")))
            .catch(() => setError(t("slash.code.copyFailed")));
    };

    /** Ends the session (`/exit`), as Stop does on the session's page. */
    const endSession = () => {
        setError(null);
        startTransition(() => {
            void runAction(
                () => postCode<{ error?: string }>("/api/polar/code/cancel", { sessionId }),
                setError
            ).then((result) => {
                if (result?.error) setError(result.error);
                read();
            });
        });
    };

    // Stop pressed, the turn not ended yet: the Stop button says "Stopping..."
    // until the session leaves working, as Claude Code and Codex do.
    const [stopping, setStopping] = useState(false);
    /** Interrupt the agent's turn: `/stop`, and the Stop on a running subagent. */
    const stopTurn = () => {
        setError(null);
        setStopping(true);
        startTransition(() => {
            void runAction(
                () => postCode<{ error?: string }>("/api/polar/code/interrupt", { sessionId }),
                setError
            ).then((result) => {
                if (result?.error) {
                    setError(result.error);
                    setStopping(false);
                }
                read();
                // The stop answers once the turn ended. Still working a little
                // after that, Stop is offered again rather than left spinning.
                window.setTimeout(() => setStopping(false), STOP_SETTLE_MS);
            });
        });
    };

    /** What a "/" command does here: Polaris's own run on this screen, the
     *  rest go to the agent in its CLI's own spelling. */
    const runCommand = (command: codeCommands.CodeCommand, rest: string) => {
        setReply("");
        setInfo(null);
        if (command === "goal") return goalCommand(rest);
        if (command === "copy") return copyAnswer(rest);
        if (command === "exit") return endSession();
        // The CLI holds this conversation: a side question would be a turn in it
        // (Polaris's own agent answers one itself, out of the conversation).
        if (command === "btw" && !(cli && codeCommands.forwardedText(command, rest, cli)))
            return setInfo(t("slash.code.btwHere"));
        if (command === "hooks")
            return settingsPath.openFromChat((href) => router.push(href), "hooks");
        if (command === "config") {
            return void runConfigCommand(rest, t as never).then((done) =>
                done.kind === "open"
                    ? settingsPath.openFromChat((href) => router.push(href), "agents")
                    : setInfo(done.text)
            );
        }
        if (command === "memory") {
            if (!thread?.view.repoFullName) return setInfo(t("slash.code.memoryNone"));
            return setMemoryOpen(true);
        }
        if (command === "help") return setReply("/");
        if (command === "new") return onNew();
        if (command === "resume") return onHistory();
        if (command === "diff") return openPane(pane ? "changes" : null);
        if (command === "context") return setShowContext(true);
        if (command === "export") {
            const format = rest.toLowerCase() === "jsonl" ? "jsonl" : "md";
            return downloadTranscript(
                sessionId,
                format,
                t(format === "jsonl" ? "code.export.jsonl" : "code.export.markdown")
            );
        }
        if (command === "rename") {
            if (!rest) return setReply("/rename ");
            setError(null);
            // The history keeps a title to 80 characters.
            return void onRename(sessionId, rest.slice(0, 80)).then((renamed) => {
                if (renamed) read();
                else setError(t("slash.code.renameFailed"));
            });
        }
        if (command === "stop") return stopTurn();
        const text = cli ? codeCommands.forwardedText(command, rest, cli) : null;
        // A command this agent has no spelling of says so instead of doing nothing.
        if (!text || !cli) return setInfo(t("slash.code.notHere", { command }));
        // In Chat the text goes over the agent's protocol, where only some
        // agents run it; the rest would hand the model "/name" as words.
        if (liveSurface === "chat" && !codeCommands.runsInChat(command, cli))
            return setInfo(t("slash.code.notInChat", { command }));
        sendText(text);
    };

    // Stopping is steering the session, not starting one: whoever manages it may.
    const canStop = live && (thread?.canManage ?? false);
    // Find in the conversation, over the words of every block of the thread.
    const [finding, setFinding] = useState(false);
    const findInput = useRef<HTMLInputElement | null>(null);
    useEffect(() => setFinding(false), [sessionId]);
    const openFind = () => {
        setFinding(true);
        findInput.current?.select();
    };
    useCodeKeys(keysRoot, fullPage && (pane?.focused ?? true), {
        "code.find": openFind,
        // One press, as Claude Code's "esc to interrupt"; idle, Escape is left alone.
        "code.interrupt": () => {
            // A stop already on its way is not asked for again.
            if (!canStop || stopping || thread?.session.state !== "working") return false;
            stopTurn();
        },
        "code.focusComposer": () => focusInput(inputId),
        "code.commands": () => {
            setReply("/");
            focusInput(inputId);
        },
        "code.toggleWorkspace": () => {
            // The workbench has its own panel for these.
            if (pane || !thread?.canManage) return false;
            if (workspace) setSheet(false);
            else openPane(null);
        }
    });

    // The mode the agent is in, changeable while it runs: only for a tool that
    // takes one, on a session that picked one (otherwise the place and Enigma
    // decided, and Polaris does not know the mode in force).
    const liveMode =
        cli && core.takesPermissionMode(cli) && thread?.session.live
            ? (thread.view.permissionMode ?? null)
            : null;
    const changeMode = (mode: core.SessionPermissionMode) => {
        setError(null);
        startTransition(() => {
            void runAction(
                () => postCode<{ error?: string }>("/api/polar/code/mode", { sessionId, mode }),
                setError
            ).then((result) => {
                if (result?.error) setError(result.error);
                read();
            });
        });
    };

    // What the session does with its work once it is done, while it is on it.
    const liveFinish = thread?.goal?.finish;
    const changeFinish = (finish: FinishMode | null) => {
        setError(null);
        startTransition(() => {
            void runAction(
                () =>
                    postCode<{ error?: string }>("/api/polar/code/goal", {
                        action: "finish",
                        sessionId,
                        finish
                    }),
                setError
            ).then((result) => {
                if (result?.error) setError(result.error);
                read();
            });
        });
    };

    // Terminal or Chat, for an agent Polaris can drive over ACP where it runs.
    const liveSurface =
        cli && thread?.session.live && acpProviders.chatAvailable(cli, thread.view.place)
            ? thread.view.surface
            : null;
    // Alt+J changes between the chat and the terminal, where both can be had.
    const surfaceKey = useRef<() => void>(() => {});
    surfaceKey.current = () => {
        if (liveSurface && thread?.canManage)
            changeSurface(liveSurface === "chat" ? "terminal" : "chat");
    };
    useEffect(() => {
        const pressed = (event: KeyboardEvent) => {
            if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.code !== "KeyJ" || event.defaultPrevented) return;
            event.preventDefault();
            surfaceKey.current();
        };
        window.addEventListener("keydown", pressed);
        return () => window.removeEventListener("keydown", pressed);
    }, []);
    const changeSurface = (surface: acpProviders.SessionSurface) => {
        if (surface === liveSurface) return;
        setError(null);
        startTransition(() => {
            void runAction(
                () =>
                    postCode<{ error?: string }>("/api/polar/code/surface", { sessionId, surface }),
                setError
            ).then((result) => {
                if (result?.error) setError(result.error);
                read();
            });
        });
    };

    // The model, changeable while it runs (`changesModelLive`), among the models
    // of the source it already signs in with. The sources are the start
    // picker's, read once here when this tab has not read them yet.
    const modelLive = Boolean(
        thread?.session.live && thread.view && acpProviders.changesModelLive(thread.view)
    );
    const [sources, setSources] = useState<readonly CodeSource[] | null>(
        () => choicesCache?.code?.sources ?? null
    );
    useEffect(() => {
        if (!modelLive || sources !== null) return;
        void readPoll<Choices | null>("/api/polar/code/choices", {}, signal())
            .then((loaded) => {
                if (!loaded) return;
                choicesCache = loaded;
                setSources(loaded.code?.sources ?? []);
            })
            .catch(() => undefined);
    }, [modelLive, sources, signal]);
    const view = thread?.view ?? null;
    const liveSource = modelLive && view && sources ? liveSourceFor(sources, view) : null;
    const livePick: CodePick | null = liveSource
        ? {
              source: liveSource.key,
              provider: view?.modelChoice?.provider ?? liveSource.models[0]?.provider ?? "",
              model: view?.modelChoice?.model ?? null
          }
        : null;
    // The account, changeable while it runs, for a session that signs in with
    // a stored account rather than its machine's own login.
    const liveAccount = Boolean(
        thread?.session.live && thread.canManage && !thread.view.useMachineLogin
    );
    // Another agent or model, for a session on Polaris with a branch to carry
    // the work on - running, still starting or ended: the same checks the
    // switch makes on the server.
    const liveSwitch = canSwitchAgent(thread ?? null);
    // The effort, changeable while it runs, for a tool with an effort command.
    const liveEffort = Boolean(
        cli && core.agentEffortLevels(cli).length > 0 && thread?.session.live
    );
    const changeEffort = (next: core.AgentEffortLevel) => {
        if (next === view?.effort) return;
        setError(null);
        startTransition(() => {
            void runAction(
                () =>
                    postCode<{ error?: string }>("/api/polar/code/effort", {
                        sessionId,
                        effort: next
                    }),
                setError
            ).then((result) => {
                if (result?.error) setError(result.error);
                read();
            });
        });
    };
    const liveSpeed =
        thread?.session.live &&
        view &&
        offersFastMode({
            cli: view.cli,
            place: view.place,
            surface: view.surface,
            listed: Boolean(
                liveSource?.models.find(
                    (entry) => entry.model === (view.modelChoice?.model ?? null)
                )?.fast
            ),
            provider: view.modelChoice?.provider,
            model: view.modelChoice?.model
        })
            ? {
                  fast: view.fast,
                  onChange: (fast: boolean) => {
                      if (fast === view.fast) return;
                      setError(null);
                      startTransition(() => {
                          void runAction(
                              () =>
                                  postCode<{ error?: string }>("/api/polar/code/fast", {
                                      sessionId,
                                      fast
                                  }),
                              setError
                          ).then((result) => {
                              if (result?.error) setError(result.error);
                              read();
                          });
                      });
                  }
              }
            : null;
    // One step of effort, and Terminal or Chat, from the keyboard.
    const stepEffort = (by: 1 | -1) => {
        if (!liveEffort || !cli) return false;
        const levels = core.agentEffortLevels(cli);
        const at = view?.effort ? levels.indexOf(view.effort) : -1;
        // With none picked, the first press lands on the end it came from.
        const next = levels[at === -1 ? (by === 1 ? levels.length - 1 : 0) : at + by];
        if (next) changeEffort(next);
    };
    useCodeKeys(keysRoot, fullPage && (pane?.focused ?? true), {
        "code.increaseEffort": () => stepEffort(1),
        "code.decreaseEffort": () => stepEffort(-1),
        "code.toggleSurface": () => {
            if (liveSurface === null) return false;
            changeSurface(liveSurface === "chat" ? "terminal" : "chat");
        }
    });
    const changeModel = (next: CodePick) => {
        if (next.source !== livePick?.source || next.model === livePick.model) return;
        setError(null);
        startTransition(() => {
            void runAction(
                () =>
                    postCode<{ error?: string }>("/api/polar/code/model", {
                        sessionId,
                        model: next.model
                    }),
                setError
            ).then((result) => {
                if (result?.error) setError(result.error);
                read();
            });
        });
    };

    const session = thread?.session;
    const blocks = useMemo(() => codeBlocks(thread?.entries ?? []), [thread]);
    // How the agent's steps show: the person's pick, compact until they make one.
    const stepsPick = useCodeSteps();
    const stepView = stepsPick ?? DEFAULT_CODE_STEP_VIEW;
    const hasSteps = useMemo(
        () => (thread?.entries ?? []).some((entry) => entry.type === "tool"),
        [thread]
    );
    const blockTexts = useMemo(
        () =>
            finding
                ? blocks.map((block) =>
                      block.kind === "message"
                          ? block.entry.text
                          : block.entries
                                .flatMap((entry) => [
                                    entry.text,
                                    entry.detail,
                                    entry.step?.input,
                                    entry.step?.output
                                ])
                                .join("\n")
                  )
                : [],
        [finding, blocks]
    );
    // The places a stopped session can be continued on, read once it stopped.
    const places = useCodeComputers(!live && !!thread?.canManage && canPrompt);
    // The agent mid-turn draws its steps moving; a message on its way to it
    // draws the indicator under it. A session that is only open - waiting,
    // idle - draws nothing that moves.
    const turning = live && session?.state === "working";
    useEffect(() => {
        if (!turning) setStopping(false);
    }, [turning]);
    // A session whose machine is still coming up is already on its message.
    const starting =
        live && session?.state === "starting" && (blocks.length > 0 || Boolean(firstPrompt));
    const indicator =
        live &&
        (pending || starting || (turning && blocks.length > 0 && blocks.at(-1)?.kind !== "work"));
    // Sending again and answering again are new turns: only for whoever may
    // steer it, while it is open and between turns.
    const retry = useMemo(() => codeRetryOf(thread?.entries ?? []), [thread]);
    const canRetry = live && !!thread?.canManage && canPrompt && !busy && !turning && !pending;
    const askAgain = () =>
        retry.ask && sendText(parseVoiceDelegation(retry.ask.text) ?? retry.ask.text);
    useEffect(() => () => answerActions.stopReading(), []);
    const answerMarks = answerActions.useAnswerMarks({ session: sessionId });
    // Polaris's own agent rewinds its conversation, its files or both
    // (`/rewind`). Any other agent only has its files put back, from the
    // snapshot taken before that message's turn.
    const native = cli === NATIVE_ENGINE;
    const rewinds = live && !!thread?.canManage && (!native || canPrompt);
    const rewindToast = useToast();
    const restoreFiles = async (prompt: string, nth: number) => {
        // Loaded on the press: the panel is on every screen, its sessions are not.
        const actions = await import("@/components/agents/sessions/actions").catch(() => null);
        const listed = await actions?.sessionTurnsAction(sessionId).catch(() => null);
        const answer = listed?.answer;
        const turns = answer?.kind === "listing" ? answer.listing.turns : null;
        const to = turns ? rewindTurnId(turns, prompt, nth) : null;
        if (!actions || !to) {
            rewindToast.show({ title: t(turns ? "code.rewind.noSnapshot" : "code.rewind.failed") });
            return;
        }
        const stepped = await actions.stepSessionTurnAction({ sessionId, direction: "undo", to }).catch(
            () => null
        );
        const done =
            stepped?.answer?.kind === "done" &&
            (stepped.answer.result.kind === "undone" || stepped.answer.result.kind === "restored");
        rewindToast.show({ title: t(done ? "code.rewind.restored" : "code.rewind.failed") });
    };
    const rewindTo = async (entry: PolarCodeEntry) => {
        const choice = await askRewind(native);
        if (!choice) return;
        const users = (thread?.entries ?? []).filter(
            (other) =>
                other.type === "message" &&
                other.role === "user" &&
                other.text.trim() === entry.text.trim()
        );
        // The same prompt sent again later: which one, counted from the newest.
        const nth = Math.max(1, users.length - users.indexOf(entry));
        if (native) sendText(rewindCommand(entry.text, nth, choice));
        else await restoreFiles(entry.text, nth);
    };
    // Somebody who received a message masked cannot send it again: the agent
    // would be told the mask.
    const whole = (entry: PolarCodeEntry | null | undefined) =>
        thread?.starter !== false || !entry?.text.includes(MASK_MARK);
    const messageActions = (entry: PolarCodeEntry): CodeMessageActions => ({
        onCompose: setReply,
        repo: thread?.view.repoFullName,
        ...(rewinds && whole(entry) && entry.role === "user" && !entry.text.trim().startsWith("/")
            ? { onRewind: () => void rewindTo(entry) }
            : {}),
        onResend: canRetry && whole(retry.ask) && entry === retry.ask ? askAgain : undefined,
        onRegenerate: canRetry && whole(retry.ask) && entry === retry.answer ? askAgain : undefined,
        onSaveCommand: () =>
            setCommandDraft({
                prompt: (parseVoiceDelegation(entry.text) ?? entry.text).slice(
                    0,
                    POLAR_COMMAND_PROMPT_MAX
                )
            }),
        speech: voiceKit.voice.speech,
        payer: voiceKit.payer,
        // Only a stored message can be marked: a thread cached before entries
        // had ids has none, and only the person who started it may mark it.
        ...(UUID.test(entry.id ?? "") && thread?.canManage
            ? {
                  mark: answerMarks.marks[entry.id] ?? null,
                  onMark: (change: answerActions.MarkChange) => answerMarks.mark(entry.id, change)
              }
            : {})
    });

    /** Carry on in a new session on the same branch, with the conversation so
     *  far where the agent can take it, and open it here. `target` moves it to
     *  another place; absent, it stays where it ran. */
    const carryOn = (target?: CodePlaceTarget) => {
        setError(null);
        startTransition(() => {
            void runAction(
                () =>
                    postCode<{ id?: string; error?: string }>("/api/polar/code/continue", {
                        sessionId,
                        ...(target ? { target } : {})
                    }),
                setError
            ).then((result) => {
                if (!result) return;
                if (result.id) onOpen(result.id);
                else setError(result.error ?? t("code.continueFailed"));
            });
        });
    };

    /** Change a queued message, or take it back into the reply box. */
    /** Change the queue: edit or take back a message (text, or null), move
     *  one, send one now, or stop the turn and take every typed one back. */
    const changeQueued = (id: string, text: string | null) =>
        queueAction(
            text === null
                ? { action: "remove", sessionId, id }
                : { action: "edit", sessionId, id, text }
        );
    const queueAction = (
        body:
            | { action: "edit"; sessionId: string; id: string; text: string }
            | { action: "remove" | "now"; sessionId: string; id: string }
            | { action: "move"; sessionId: string; id: string; direction: "up" | "down" }
            | { action: "stop"; sessionId: string }
    ) => {
        setError(null);
        startTransition(() => {
            void runAction(
                () =>
                    postCode<{ text?: string; gone?: boolean; error?: string }>(
                        "/api/polar/code/queue",
                        body
                    ),
                setError
            ).then((result) => {
                if (result?.error) setError(result.error);
                else if (result?.gone) setError(t("code.queue.gone"));
                // Taken back, or a "Send now" that did not go: the words
                // return to the reply box rather than being lost.
                if (result?.text) {
                    const back = result.text;
                    setReply((current) => (current.trim() ? `${back}\n\n${current}` : back));
                }
                read();
            });
        });
    };

    // The subagents the last prompt started, against what it allows: a
    // number typed in it, else the person's size guideline (`sizing.ts`).
    const lastPrompt = thread
        ? [...thread.entries]
              .reverse()
              .find((entry) => entry.type === "message" && entry.role === "user")
        : undefined;
    const promptSince = lastPrompt ? Date.parse(lastPrompt.at) : 0;
    const agentCounter =
        thread && (thread.subagents ?? []).length > 0
            ? subagentSizing.agentCounter(thread.subagents, {
                  ...subagentSizing.effectiveBudget({
                      prompt: lastPrompt?.text ?? "",
                      setting: workflowSettings.workflowSize
                  }),
                  since: Number.isFinite(promptSince) ? promptSince : 0
              })
            : null;
    // The status line, from what the session reported.
    const statusParts = codeStatus.codeStatusParts({
        model: thread?.model ?? null,
        effort: view?.effort ?? null,
        context: thread?.context ?? null,
        costUsd: view?.usage?.costUsd ?? null,
        branch: session?.branch ?? "",
        agents: agentCounter
    });

    /** Take this session out of the queue it is waiting in. */
    const cancelQueued = () => {
        setError(null);
        startTransition(() => {
            void runAction(
                () => postCode<{ error?: string }>("/api/polar/code/cancel", { sessionId }),
                setError
            ).then((result) => {
                if (result?.error) setError(result.error);
                read();
            });
        });
    };

    // A stopped session keeps its reply box, like any chat: what is sent there
    // starts it again on its own conversation (`reopenSessionAs`). Only work
    // still held in its kept container cannot start again yet.
    const reopenable = Boolean(
        thread?.canManage && canPrompt && thread.view.work?.state !== "kept"
    );
    const dock = !thread ? null : !live && !reopenable ? (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <Notice>{t("code.ended")}</Notice>
                {thread.canManage && canPrompt ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => carryOn()}
                            disabled={busy}
                        >
                            {t("code.continue")}
                        </Button>
                        <span className="text-muted-foreground text-xs">
                            {t("code.place.continueOn")}
                        </span>
                        <CodePlacePicker
                            computers={places}
                            value={thread.view.runnerId ?? thread.view.hostId ?? null}
                            onChange={(id) => carryOn(codePlaceTarget(places, id))}
                            disabled={busy}
                        />
                    </div>
                ) : null}
            </div>
            {error ? <Notice error>{error}</Notice> : null}
        </div>
    ) : !canPrompt ? (
        <Notice>{t("code.readOnly")}</Notice>
    ) : (
        <div className="flex min-w-0 flex-col gap-2">
            {thread.queued ? (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <Notice>
                        {thread.queued.reason ?? t("code.queued.waiting")}
                        {thread.queued.position
                            ? ` ${t("code.queued.position", { position: thread.queued.position })}`
                            : ""}
                    </Notice>
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={cancelQueued}
                        disabled={busy}
                    >
                        {t("code.queued.cancel")}
                    </Button>
                </div>
            ) : null}
            {/* A thread cached before todos existed has none. */}
            {/* A thread cached before goals existed has none. */}
            {thread.goal ? (
                <PolarGoalBar
                    goal={thread.goal}
                    busy={busy || turning}
                    onContinue={() => thread.goal && sendText(goals.continuationText(thread.goal))}
                    onClear={clearGoal}
                    onChange={(change) =>
                        startTransition(() => {
                            void runAction(
                                () =>
                                    postCode<{ error?: string }>("/api/polar/code/goal", {
                                        ...change,
                                        sessionId
                                    }),
                                setError
                            ).then((result) => {
                                if (result?.error) setError(result.error);
                                read();
                            });
                        })
                    }
                />
            ) : null}
            {memoryOpen && thread.view.repoFullName ? (
                <div className="flex min-w-0 items-start gap-2 rounded-lg border border-border px-3 py-2">
                    <div className="min-w-0 flex-1">
                        <ClientMessages namespaces={["agents"]} fallback={null}>
                            <RepoMemorySection repoFullName={thread.view.repoFullName} />
                        </ClientMessages>
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("slash.code.memoryClose")}
                        title={t("slash.code.memoryClose")}
                        onClick={() => setMemoryOpen(false)}
                    >
                        <X />
                    </Button>
                </div>
            ) : null}
            <CodeTodos todos={thread.todos ?? []} canReveal={thread.starter !== false} />
            {thread.permission?.ask ? (
                <CodeAskCard
                    key={thread.permission.id}
                    requestId={thread.permission.id}
                    ask={thread.permission.ask}
                    onAnswered={read}
                />
            ) : thread.permission ? (
                <CodePermission
                    key={thread.permission.id}
                    asked={thread.permission}
                    canReveal={thread.starter !== false}
                    onAnswered={read}
                />
            ) : null}
            {(thread.childAsks ?? []).map(({ sessionId: child, title, permission }) => (
                <div key={permission.id} className="flex min-w-0 flex-col gap-1">
                    <p className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                        <span className="min-w-0 truncate">
                            {t("code.permission.fromChild", { title })}
                        </span>
                        <Link
                            href={sessionPath(child)}
                            className="shrink-0 py-1 underline underline-offset-2 hover:text-foreground"
                        >
                            {t("code.permission.openChild")}
                        </Link>
                    </p>
                    {permission.ask ? (
                        <CodeAskCard
                            requestId={permission.id}
                            ask={permission.ask}
                            onAnswered={read}
                            numberKeys={false}
                        />
                    ) : (
                        <CodePermission asked={permission} canReveal onAnswered={read} />
                    )}
                </div>
            ))}
            {showContext ? (
                <CodeContextCard
                    context={thread.context ?? null}
                    model={thread.model ?? null}
                    onClose={() => setShowContext(false)}
                />
            ) : null}
            {/* A thread cached before the queue existed has none. */}
            <CodeQueuedList
                waiting={thread.waiting ?? []}
                steers={thread.steers === true && turning}
                disabled={busy}
                onEdit={(id, text) => changeQueued(id, text)}
                onTakeBack={(id) => changeQueued(id, null)}
                onMove={(id, direction) =>
                    queueAction({ action: "move", sessionId, id, direction })
                }
                onSendNow={canStop ? (id) => queueAction({ action: "now", sessionId, id }) : null}
                onStopAll={
                    canStop && turning ? () => queueAction({ action: "stop", sessionId }) : null
                }
            />
            {thread.context ? (
                // How full the agent's own conversation is: the tool compacts it
                // itself, so there is nothing here to press.
                <ContextBar
                    used={thread.context.used}
                    draft={estimateTokens(reply)}
                    window={thread.context.window}
                    canCompact={false}
                    onCompact={null}
                />
            ) : null}
            {call ? (
                // Above the box, which stays in use under it, as in Chat.
                <CodeVoiceCall
                    sessionId={sessionId}
                    thread={thread}
                    kit={voiceKit}
                    greeting={call.greeting}
                    watching={call.watching}
                    realtime={call.realtime ?? null}
                    onRealtime={(link) => onCall({ greeting: null, watching: [], realtime: link })}
                    onOpen={(next, say, watching) => {
                        onCall({ ...call, greeting: say || null, watching: [...watching] });
                        onOpen(next);
                    }}
                    onEnd={() => onCall(null)}
                />
            ) : null}
            <PickedChips
                picks={picks}
                onRemove={(index) => setPicks((list) => list.filter((_, at) => at !== index))}
            />
            <div className="relative">
                {slash.list}
                <PolarComposer
                    marks={slash.marks}
                    header={slash.fields}
                    textareaProps={{
                        ...slash.textareaProps,
                        onKeyDown: (event) => {
                            // Ctrl or Cmd+Enter in an empty box sends the first
                            // message still waiting, without reaching for it.
                            const first = thread.waiting?.[0];
                            if (
                                first &&
                                canStop &&
                                !busy &&
                                !reply.trim() &&
                                event.key === "Enter" &&
                                (event.ctrlKey || event.metaKey) &&
                                !event.shiftKey
                            ) {
                                event.preventDefault();
                                void queueAction({ action: "now", sessionId, id: first.id });
                                return;
                            }
                            suggestion.onKeyDown(slash.textareaProps.onKeyDown)(event);
                        },
                        "aria-describedby": suggestion.describedBy
                    }}
                    beforeInput={suggestion.beforeInput}
                    kit={voiceKit}
                    inCall={call !== null}
                    notice={parts.notice}
                    onNotice={parts.setNotice}
                    inputId={inputId}
                    label={t("code.reply")}
                    value={reply}
                    onValueChange={setReply}
                    placeholder={suggestion.placeholder(t("code.reply"))}
                    disabled={busy}
                    maxLength={PROMPT_MAX}
                    onSubmit={send}
                    sent={said > 0 ? userWords(thread?.entries ?? []) : undefined}
                    views={
                        thread?.canManage
                            ? (
                                  [
                                      ["files", FolderTree],
                                      ["preview", Globe],
                                      ...(thread.view.place === "local"
                                          ? ([["browser", MousePointer2]] as const)
                                          : []),
                                      ["changes", GitCompare],
                                      ["terminal", SquareTerminal]
                                  ] as const
                              ).map(([pane, Icon]): PlusMenuView => ({
                                  id: pane,
                                  label: t(`code.pane.${pane}`),
                                  icon: <Icon />,
                                  onSelect: () => openPane(pane)
                              }))
                            : undefined
                    }
                    picker={
                        liveSource ||
                        liveMode ||
                        liveEffort ||
                        liveAccount ||
                        liveSurface ||
                        liveSwitch ? (
                            <>
                                {/* Both dialogs speak the Agents app's words, which the
                                shell does not hand to Polar (BUG-0037). */}
                                {liveSwitch ? (
                                    <ClientMessages namespaces={["agents"]} fallback={null}>
                                        <CodeAgentSwitch
                                            sessionId={sessionId}
                                            disabled={busy}
                                            onSwitched={(id) =>
                                                id === sessionId ? read() : onOpen(id)
                                            }
                                            onError={setError}
                                        />
                                    </ClientMessages>
                                ) : null}
                                {liveAccount ? (
                                    <ClientMessages namespaces={["agents"]} fallback={null}>
                                        <CodeAccountSwitch
                                            sessionId={sessionId}
                                            disabled={busy}
                                            onSwitched={read}
                                            onError={setError}
                                        />
                                    </ClientMessages>
                                ) : null}
                                {liveSource ? (
                                    <CodeModelPicker
                                        sources={[liveSource]}
                                        value={livePick}
                                        onChange={changeModel}
                                        automatic={false}
                                        disabled={busy}
                                        open={modelOpen}
                                        onOpenChange={setModelOpen}
                                        speed={liveSpeed}
                                        effort={
                                            liveEffort && cli
                                                ? codeEffort(
                                                      cli,
                                                      view?.effort ?? null,
                                                      changeEffort,
                                                      t
                                                  )
                                                : null
                                        }
                                    />
                                ) : null}
                                {liveMode ? (
                                    <PermissionModePicker
                                        value={liveMode}
                                        onChange={changeMode}
                                        finish={
                                            thread?.view.repoFullName
                                                ? {
                                                      value:
                                                          liveFinish && finishActive(liveFinish)
                                                              ? liveFinish.mode
                                                              : null,
                                                      onChange: changeFinish
                                                  }
                                                : null
                                        }
                                        disabled={busy}
                                    />
                                ) : null}
                                {liveSurface ? (
                                    <SessionSurfacePicker
                                        value={liveSurface}
                                        onChange={changeSurface}
                                        disabled={busy}
                                    />
                                ) : null}
                            </>
                        ) : null
                    }
                    attach={parts.attach}
                    voiceMode={parts.voiceMode}
                    submit={{
                        // Mid-turn with nothing typed the button stops the turn, as
                        // in Chat; with words in the box it sends them (queued).
                        busy: canStop && turning && !reply.trim(),
                        disabled:
                            !reply.trim() ||
                            busy ||
                            parts.uploads.uploading ||
                            parts.uploads.failed,
                        sendLabel: t("code.send"),
                        stopLabel: t("code.queue.stopTurn"),
                        onStop: stopTurn,
                        stopping,
                        stoppingLabel: t("actions.stopping")
                    }}
                />
            </div>
            <CodeStatusLine
                parts={statusParts}
                onStopAll={live && thread?.canManage && canPrompt ? stopTurn : null}
            />
            {error ? <Notice error>{error}</Notice> : info ? <Notice>{info}</Notice> : null}
        </div>
    );

    const changed = turnChanges(blocks, turning || pending);

    const sessionBar = (
        <>
            {session && !pane ? (
                <span className="flex shrink-0 items-center gap-1.5">
                    <StateDot state={session.state} />
                    {session.stateLabel}
                </span>
            ) : null}
            {hasSteps ? <StepsToggle view={stepView} /> : null}
            {blocks.length > 0 ? (
                <button
                    type="button"
                    onClick={openFind}
                    aria-label={t("find.label")}
                    title={t("find.label")}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:size-11"
                >
                    <Search className="size-4" />
                </button>
            ) : null}
            {thread?.canManage && !pane ? (
                <button
                    type="button"
                    onClick={() => openPane(null)}
                    aria-label={t("code.pane.open")}
                    title={t("code.pane.open")}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:size-11"
                >
                    <PanelRight className="size-4" />
                </button>
            ) : null}
            {thread?.canManage ? <SessionTools session={thread.view} /> : null}
            {thread?.canManage ? <SessionEnvironmentButton sessionId={sessionId} /> : null}
            {thread?.canManage ? (
                <SessionDetailsButton session={thread.view} stateLabel={session?.stateLabel} />
            ) : null}
            {thread ? <CodeSessionMenu sessionId={sessionId} onKeysHelp={onKeysHelp} /> : null}
        </>
    );

    return (
        <>
            {pane ? (
                <PaneActions folded={t("bench.tools")}>{sessionBar}</PaneActions>
            ) : (
                <CodeSessionBar
                    fullPage={fullPage}
                    repo={session?.repo ?? ""}
                    branch={session?.branch ?? ""}
                >
                    {sessionBar}
                </CodeSessionBar>
            )}
            <PolarThreadFrame fullPage={fullPage} dock={dock}>
                {thread === undefined && failed ? (
                    <div className="flex flex-col items-start gap-2">
                        <p role="alert" className="text-sm text-muted-foreground">
                            {t("code.unreachable")}
                        </p>
                        <Button type="button" size="sm" variant="outline" onClick={read}>
                            {t("code.retry")}
                        </Button>
                    </div>
                ) : thread === undefined ? (
                    <div className="space-y-2" aria-busy>
                        {[0, 1, 2].map((key) => (
                            <div
                                key={key}
                                className="h-5 rounded bg-muted motion-safe:animate-pulse"
                            />
                        ))}
                    </div>
                ) : thread === null ? (
                    <p className="text-sm text-muted-foreground">{t("code.gone")}</p>
                ) : (
                    <>
                        {hasSteps && stepsPick === null && thread.canManage ? <StepsOffer /> : null}
                        {canPrompt ? (
                            <SelectionQuote
                                onQuote={(text) => {
                                    setReply((current) => withQuote(current, text));
                                    focusInput(inputId);
                                }}
                            />
                        ) : null}
                        {finding ? (
                            <ThreadFindBar
                                texts={blockTexts}
                                inputRef={findInput}
                                onClose={() => setFinding(false)}
                            />
                        ) : null}
                        {thread.hasEarlier ? (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="self-center [@media(pointer:coarse)]:h-11"
                                onClick={() => setPages(pages + 1)}
                            >
                                {t("code.showEarlier")}
                            </Button>
                        ) : null}
                        {blocks.map((block, index) => (
                            <div
                                // A thread cached before entries had ids has none.
                                key={
                                    block.kind === "message"
                                        ? block.entry.id || `${block.entry.at}-${index}`
                                        : `${block.entries[0]?.at}-${index}`
                                }
                                className="contents"
                                data-find={index}
                            >
                            {block.kind === "message" ? (
                                <CodeMessage
                                    entry={block.entry}
                                    actions={messageActions(block.entry)}
                                    canReveal={thread.starter !== false}
                                    last={index === blocks.length - 1}
                                />
                            ) : (
                                <CodeActions
                                    entries={block.entries}
                                    sessionId={live ? sessionId : null}
                                    detailed={stepView === "detailed"}
                                    // A message sent mid-turn leaves the running steps
                                    // live; one sent after it does not revive the last.
                                    thinking={
                                        turning &&
                                        (!pending || sent?.during === true) &&
                                        index === blocks.length - 1 &&
                                        !block.entries.some(
                                            (entry) => entry.step?.state === "running"
                                        )
                                    }
                                    waitingOn={
                                        thread.permission && !thread.permission.ask
                                            ? thread.permission.tool
                                            : null
                                    }
                                    subagents={thread.subagents ?? []}
                                    canReveal={thread.starter !== false}
                                />
                            )}
                            {changed.has(index) ? (
                                <TurnChangesCard
                                    files={changed.get(index)!}
                                    onReview={thread.canManage ? () => openPane("changes") : null}
                                />
                            ) : null}
                            </div>
                        ))}
                        {/* A thread cached before subagents were read has none. */}
                        <CodeSubagents
                            sessionId={sessionId}
                            subagents={thread.subagents ?? []}
                            onStop={live && thread.canManage && canPrompt ? stopTurn : null}
                            stopping={busy}
                        />
                        {firstPrompt && !thread.entries.some((entry) => entry.role === "user") ? (
                            <Message from="user">
                                <MessageContent from="user">
                                    <p className="whitespace-pre-wrap">{firstPrompt}</p>
                                </MessageContent>
                            </Message>
                        ) : null}
                        <WaitingPrompts sessionId={sessionId} onSent={read} />
                        {sent !== null && pending ? (
                            <Message from="user">
                                <MessageContent from="user">
                                    <p className="whitespace-pre-wrap">{sent.text}</p>
                                </MessageContent>
                            </Message>
                        ) : null}
                        {draft && drafts.isThought(draft) ? (
                            <Reasoning isStreaming text={draft.text} />
                        ) : draft ? (
                            <Message from="assistant">
                                <MessageContent from="assistant">
                                    <MessageResponse>{draft.text}</MessageResponse>
                                </MessageContent>
                            </Message>
                        ) : null}
                        {indicator && !draft ? (
                            <div
                                className="flex items-center gap-2 text-xs text-muted-foreground"
                                role="status"
                            >
                                <ThinkingOrb state="solving" size={20} decorative />
                                <div className="flex min-w-0 flex-col">
                                    <Shimmer>
                                        <BusyVerb />
                                    </Shimmer>
                                    {starting && thread.canManage ? (
                                        <ClientMessages namespaces={["agents"]} fallback={null}>
                                            <CodeBootDetail sessionId={sessionId} />
                                        </ClientMessages>
                                    ) : (
                                        <BusyTip surface="code" />
                                    )}
                                </div>
                            </div>
                        ) : null}
                        {thread.entries.length === 0 && live && !indicator ? (
                            <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                <ThinkingOrb state="breathing" size={20} decorative />
                                <Shimmer>
                                    {thread.session.state === "starting" && thread.canManage ? (
                                        <ClientMessages
                                            namespaces={["agents"]}
                                            fallback={t("code.quiet")}
                                        >
                                            <CodeBootLine
                                                sessionId={sessionId}
                                                fallback={t("code.quiet")}
                                            />
                                        </ClientMessages>
                                    ) : (
                                        t("code.quiet")
                                    )}
                                </Shimmer>
                            </div>
                        ) : null}
                        {thread.error ? <Notice error>{thread.error}</Notice> : null}
                        {thread.refusedSignIn ? (
                            <SignInRefusedNotice account={thread.refusedSignIn.account} />
                        ) : null}
                        {thread.signInNeeded ? (
                            <SignInNeededNotice agent={thread.signInNeeded} />
                        ) : null}
                        {/* The workspace beside says it where there is one. */}
                        {pane?.visible && live && thread.canManage && thread.view.place === "local" ? (
                            <PausedBanner sessionId={sessionId} />
                        ) : null}
                        {thread.stopped &&
                        live &&
                        thread.canManage &&
                        canPrompt &&
                        !turning &&
                        !pending ? (
                            <div
                                role="status"
                                className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3 text-sm"
                            >
                                <span className="min-w-0 flex-1 basis-48 break-words">
                                    {t(
                                        thread.stopped === "loop"
                                            ? "code.stopped.loop"
                                            : "code.stopped.steps"
                                    )}
                                </span>
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={busy}
                                    onClick={() => sendText(CONTINUE_PROMPT)}
                                >
                                    {t("code.stopped.continue")}
                                </Button>
                            </div>
                        ) : null}
                    </>
                )}
            </PolarThreadFrame>
            {thread?.canManage && !pane ? (
                <PolarCodeWorkspace
                    open={workspace}
                    onOpenChange={setSheet}
                    session={thread.view}
                    branch={thread.session.branch}
                    live={live}
                    lastEdit={thread.lastEdit ?? null}
                    lastTool={thread.lastTool ?? null}
                    requested={workspacePane}
                    onPick={(element) => {
                        takePick(element);
                        setSheet(false);
                    }}
                />
            ) : null}
            {commandDraft ? (
                <CommandForm
                    draft={commandDraft}
                    commands={own}
                    providers={providers ?? []}
                    onClose={() => setCommandDraft(null)}
                    onSaved={commandSaved}
                />
            ) : null}
            {rewindDialog}
        </>
    );
}
/** The agent's question, put where the reply goes: what it wants to do, and
 *  the three answers its own prompt has. */
function CodePermission({
    asked,
    onAnswered,
    canReveal
}: {
    canReveal: boolean;
    asked: PendingPermission;
    onAnswered: () => void;
}) {
    const t = useTranslations("polar");
    const [error, setError] = useState<string | null>(null);
    const [busy, startTransition] = useTransition();
    // An edit offered hunk by hunk: every hunk kept until rejected.
    const hunks = useMemo(
        () => (asked.hunks ? splitHunks(asked.hunks.before ?? "", asked.hunks.after) : []),
        [asked.hunks]
    );
    const [rejected, setRejected] = useState<ReadonlySet<number>>(() => new Set());
    const raw = useMemo(() => ({ detail: asked.detail, hunks }), [asked.detail, hunks]);
    const masked = useMemo(() => {
        const detail = scrubOutput(raw.detail);
        const lines = maskHunks(raw.hunks);
        return detail === raw.detail && lines === raw.hunks ? raw : { detail, hunks: lines };
    }, [raw]);
    const { value: drawn, toggle: reveal } = useReveal(raw, masked, canReveal);
    const answer = (choice: "allow" | "always" | "deny", kept?: number[]) => {
        setError(null);
        startTransition(() => {
            void runAction(
                () =>
                    sendAction<{ status?: string; error?: string }>(
                        "/api/agents/sessions/permission",
                        { requestId: asked.id, choice, ...(kept ? { hunks: kept } : {}) }
                    ),
                setError
            ).then((result) => {
                if (result?.error) setError(result.error);
                onAnswered();
            });
        });
    };
    return (
        <section
            aria-label={t("code.permission.title")}
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3"
        >
            <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                <ShieldCheck className="size-4 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 truncate">
                    {t("code.permission.asks", { tool: asked.tool })}
                </span>
            </p>
            {hunks.length > 1 ? (
                <HunkReview
                    path={asked.hunks?.path ?? ""}
                    hunks={drawn.hunks}
                    rejected={rejected}
                    onChange={setRejected}
                    disabled={busy}
                />
            ) : drawn.detail ? (
                <CodeView
                    value={drawn.detail}
                    language={asked.tool === "Bash" ? "bash" : "plaintext"}
                    label={asked.tool}
                    className="max-h-40 min-w-0 text-xs"
                />
            ) : null}
            {reveal}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                {hunks.length > 1 && rejected.size > 0 && rejected.size < hunks.length ? (
                    <Button
                        type="button"
                        size="sm"
                        className="[@media(pointer:coarse)]:h-11"
                        onClick={() =>
                            answer(
                                "allow",
                                hunks
                                    .map((hunk) => hunk.index)
                                    .filter((index) => !rejected.has(index))
                            )
                        }
                        disabled={busy}
                    >
                        {t("code.permission.apply")}
                    </Button>
                ) : null}
                <Button
                    type="button"
                    size="sm"
                    className="[@media(pointer:coarse)]:h-11"
                    onClick={() => answer("allow")}
                    disabled={busy}
                >
                    {t("code.permission.allow")}
                </Button>
                <Button
                    type="button"
                    size="sm"
                    className="[@media(pointer:coarse)]:h-11"
                    variant="outline"
                    onClick={() => answer("always")}
                    disabled={busy}
                >
                    {t("code.permission.always")}
                </Button>
                <Button
                    type="button"
                    size="sm"
                    className="[@media(pointer:coarse)]:h-11"
                    variant="ghost"
                    onClick={() => answer("deny")}
                    disabled={busy}
                >
                    {t("code.permission.deny")}
                </Button>
            </div>
            {error ? <Notice error>{error}</Notice> : null}
        </section>
    );
}

/** An edit waiting on an OK, change by change: each hunk kept or rejected,
 *  all of them at once, and how many are kept. */
function HunkReview({
    path,
    hunks,
    rejected,
    onChange,
    disabled
}: {
    path: string;
    hunks: readonly Hunk[];
    rejected: ReadonlySet<number>;
    onChange: (next: ReadonlySet<number>) => void;
    disabled: boolean;
}) {
    const t = useTranslations("polar");
    const toggle = (index: number, keep: boolean) => {
        const next = new Set(rejected);
        if (keep) next.delete(index);
        else next.add(index);
        onChange(next);
    };
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 basis-40 truncate font-mono" title={path}>
                    {path}
                </span>
                <span className="shrink-0" role="status">
                    {t("code.permission.kept", {
                        kept: hunks.length - rejected.size,
                        total: hunks.length
                    })}
                </span>
                <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={disabled || rejected.size === 0}
                    onClick={() => onChange(new Set())}
                >
                    {t("code.permission.keepAll")}
                </Button>
                <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={disabled || rejected.size === hunks.length}
                    onClick={() => onChange(new Set(hunks.map((hunk) => hunk.index)))}
                >
                    {t("code.permission.rejectAll")}
                </Button>
            </div>
            <ol className="flex max-h-80 min-w-0 flex-col gap-2 overflow-y-auto overscroll-contain">
                {hunks.map((hunk) => {
                    const kept = !rejected.has(hunk.index);
                    return (
                        <li
                            key={hunk.index}
                            className={cn(
                                "min-w-0 rounded-md border border-border",
                                !kept && "opacity-60"
                            )}
                        >
                            <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border px-2 py-1 text-xs">
                                <span className="min-w-0 flex-1 basis-24 truncate font-medium">
                                    {t("code.permission.hunk", { n: hunk.index + 1 })}
                                </span>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant={kept ? "secondary" : "ghost"}
                                    aria-pressed={kept}
                                    disabled={disabled}
                                    onClick={() => toggle(hunk.index, true)}
                                >
                                    {t("code.permission.keep")}
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant={kept ? "ghost" : "secondary"}
                                    aria-pressed={!kept}
                                    disabled={disabled}
                                    onClick={() => toggle(hunk.index, false)}
                                >
                                    {t("code.permission.reject")}
                                </Button>
                            </div>
                            <div className="min-w-0 overflow-x-auto whitespace-pre px-2 py-1 font-mono text-xs leading-5">
                                {hunk.before.map((line, index) => (
                                    <div key={`b${index}`} className="text-muted-foreground">
                                        {" "}
                                        {line}
                                    </div>
                                ))}
                                {hunk.removed.map((line, index) => (
                                    <div
                                        key={`r${index}`}
                                        className="bg-danger-soft text-danger-ink"
                                    >
                                        -{line}
                                    </div>
                                ))}
                                {hunk.added.map((line, index) => (
                                    <div
                                        key={`a${index}`}
                                        className="bg-success-soft text-success-ink"
                                    >
                                        +{line}
                                    </div>
                                ))}
                                {hunk.after.map((line, index) => (
                                    <div key={`t${index}`} className="text-muted-foreground">
                                        {" "}
                                        {line}
                                    </div>
                                ))}
                            </div>
                        </li>
                    );
                })}
            </ol>
        </div>
    );
}

/** A message of the session, in Chat's bubbles: the person's words as typed,
 *  the agent's as Markdown. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a Code message's row can do beyond copy, reply and edit; an absent
 *  action is not drawn. */
export interface CodeMessageActions {
    /** Replaces the composer's draft: edit and reply. */
    readonly onCompose: (text: string) => void;
    /** Sends the person's message again, as a new turn. */
    readonly onResend?: () => void;
    /** Asks the agent the question before this answer again. */
    readonly onRegenerate?: () => void;
    /** Opens the command form with the person's message as its prompt. */
    readonly onSaveCommand?: () => void;
    /** Puts the files back to before this message's turn, once confirmed. */
    readonly onRewind?: () => void;
    /** Whether a voice can read an answer aloud, and who pays for it. */
    readonly speech: boolean;
    readonly payer: string | null;
    /** The session's repository, for `#123` in an answer. */
    readonly repo?: string | null;
    /** The person's mark on an agent answer, and how to change it; absent
     *  where it cannot be marked. */
    readonly mark?: PolarMark | null;
    readonly onMark?: (change: answerActions.MarkChange) => Promise<boolean>;
}

/**
 * One line of a Code session, with the chat's own actions under it: copy,
 * reply (quoted into the composer) and, on the person's own message, edit
 * (back into the composer), send again and save as a command; on the agent's,
 * read aloud and, on the last one, answer again.
 */
export function CodeMessage({
    entry: raw,
    actions,
    canReveal = false,
    last = false
}: {
    /** The newest line, which keeps its actions in view on a touch screen. */
    last?: boolean;
    canReveal?: boolean;
    entry: PolarCodeEntry;
    actions: CodeMessageActions;
}) {
    const t = useTranslations("polar");
    const toast = useToast();
    const { copied, copy } = useCopied();
    const readId = `code:${raw.id || raw.at}`;
    const reading = answerActions.useReading(readId);
    const { onCompose } = actions;
    const masked = useMemo(() => maskEntry(raw), [raw]);
    const { value: entry, toggle } = useReveal(raw, masked, canReveal);
    const compact = useCompactActions();
    const tap = useTapToReveal(compact);
    // Polaris's own line (an account switch, a wait): quiet, not a reply. Its
    // times travel as ISO and are written in the reader's zone and format.
    if (entry.role === "system")
        return (
            <ClientMessages namespaces={["agents"]} fallback={null}>
                <CodeSystemLine text={entry.text} />
            </ClientMessages>
        );
    const from = entry.role === "user" ? "user" : "assistant";
    const sent = from === "user" ? readSessionMessage(entry.text) : null;
    // The words alone: said in a voice call or by another agent, not in their
    // envelope.
    const words =
        from === "user"
            ? (sent?.text ?? parseVoiceDelegation(entry.text) ?? entry.text)
            : entry.text;
    const entries: ToolbarEntry[] = [
        ...(from === "user"
            ? [
                  {
                      key: "edit",
                      label: t("actions.edit"),
                      icon: <Pencil />,
                      onSelect: () => onCompose(words),
                      main: true
                  },
                  ...(actions.onResend
                      ? [
                            {
                                key: "resend",
                                label: t("actions.resend"),
                                icon: <RotateCw />,
                                onSelect: actions.onResend
                            }
                        ]
                      : []),
                  ...(actions.onSaveCommand
                      ? [
                            {
                                key: "save",
                                label: t("commands.saveAs"),
                                icon: <BookmarkPlus />,
                                onSelect: actions.onSaveCommand
                            }
                        ]
                      : []),
                  ...(actions.onRewind
                      ? [
                            {
                                key: "rewind",
                                label: t("code.rewind.action"),
                                icon: <History />,
                                onSelect: actions.onRewind
                            }
                        ]
                      : [])
              ]
            : []),
        {
            key: "reply",
            label: t("actions.reply"),
            icon: <Reply />,
            onSelect: () => onCompose(quoteOf(words))
        },
        {
            key: "copy",
            label: copied ? t("actions.copied") : t("actions.copy"),
            icon: <CopyIcon copied={copied} />,
            onSelect: () => void copy(words),
            main: true
        },
        ...(from === "assistant" && actions.onMark
            ? [{ key: "rate" as const, mark: actions.mark ?? null, onMark: actions.onMark }]
            : []),
        ...(from === "assistant" && actions.speech && entry.text.trim()
            ? [
                  {
                      key: "speak",
                      label: reading.active ? t("actions.stopReading") : t("actions.readAloud"),
                      icon: reading.active ? <Square /> : <Volume2 />,
                      pressed: reading.active,
                      pending: reading.loading,
                      main: true,
                      onSelect: () =>
                          reading.active
                              ? answerActions.stopReading()
                              : answerActions.readAloud(
                                    readId,
                                    entry.text,
                                    actions.payer,
                                    (error) => toast.show({ title: t(`voice.errors.${error}`) })
                                )
                  }
              ]
            : [])
    ];
    return (
        <Message from={from} onClick={tap.onClick}>
            {sent ? <SentBy id={sent.id} title={sent.title} /> : null}
            <MessageContent from={from}>
                {from === "user" ? (
                    <p className="whitespace-pre-wrap">{words}</p>
                ) : (
                    <RefPreview repo={actions.repo}>
                        <MessageResponse>{linkRefs(entry.text, actions.repo)}</MessageResponse>
                    </RefPreview>
                )}
            </MessageContent>
            {toggle}
            <MessageToolbar
                mine={from === "user"}
                compact={compact}
                shown={last || tap.revealed}
                entries={entries}
                again={
                    /* Plain: an agent session's turn has no longer, shorter or
                       other-model form to ask for; it is asked again as it was. */
                    from === "assistant" && actions.onRegenerate ? (
                        <MessageAction
                            label={t("actions.regenerate")}
                            onClick={actions.onRegenerate}
                        >
                            <RotateCcw />
                        </MessageAction>
                    ) : null
                }
            />
        </Message>
    );
}

/** Which of the person's agents a message came from; it opens that session. */
function SentBy({ id, title }: { id: string; title: string }) {
    const t = useTranslations("polar");
    const pane = usePolarPane();
    const label = t("code.sentBy", { title });
    const className =
        "flex min-w-0 max-w-full items-center gap-1.5 self-end text-xs text-muted-foreground hover:text-foreground";
    const content = (
        <>
            <Bot className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{label}</span>
        </>
    );
    return pane ? (
        <button
            type="button"
            title={label}
            className={className}
            onClick={() => pane.open({ kind: "session", sessionId: id }, { title })}
        >
            {content}
        </button>
    ) : (
        <Link href={sessionViewSubject(id)} title={label} className={className}>
            {content}
        </Link>
    );
}

/** What the person sent in a session, oldest first, as they wrote it. */
function userWords(entries: readonly PolarCodeEntry[]): string[] {
    return entries
        .filter((entry) => entry.type === "message" && entry.role === "user")
        .map(
            (entry) =>
                readSessionMessage(entry.text)?.text ??
                parseVoiceDelegation(entry.text) ??
                entry.text
        );
}

/** A message quoted at the head of a reply, as Markdown, its first 200 characters. */
export function quoteOf(text: string): string {
    const quoted = text
        .trim()
        .slice(0, 200)
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    return `${quoted}\n\n`;
}
