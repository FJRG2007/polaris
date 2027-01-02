"use client";

/**
 * Polar's panel: the provider every page can feed context to, the header
 * button that opens it (Ctrl/Cmd+J, free in the shortcut table), and the
 * Chat / Code switch at its top (see `./polar-code` for Code's own side).
 *
 * The panel sits right of the content and pushes it on wide screens, floats
 * over it on narrow ones and fills the screen on a phone. Its width is
 * remembered per browser. The chat streams from /api/polar/chat; anything that
 * would change something arrives as a card to approve. Messages typed while a
 * turn runs wait in a queue above the composer, saved with the thread, and go
 * one by one when the turn ends - stopping a turn keeps them.
 */

import { keepDraftOf, newDraftKey, useKeptDraft } from "@/components/polar/use-kept-draft";
import { computerStepOf, isComputerTool, usingComputer } from "@/lib/polar/computer-steps";
import { keptFetch } from "@/lib/polar/phone/kept";
import { readProblems, type SourceProblem } from "@/lib/polar/source-problems";
import { CHAT_MODEL_PARAM, modelFromAddress } from "@/lib/polar/chat-link";
import * as serverCommand from "@/lib/polar/server-command";
import * as codeSteps from "@/lib/polar/code-steps";
import { chatStepGroup, chatStepKind } from "@/lib/polar/chat-step-group";
import * as actionDisplay from "@/lib/polar/action-display";
import { memoryApprovalLine } from "@/lib/polar/memory-notes";
import Link from "next/link";
import { PolarFailureNotice } from "./polar-failure";
import type { RouteAliasEntry } from "@/lib/polar/routing";
import * as polarFailure from "@/lib/polar/provider-failure";
import { useChat } from "@ai-sdk/react";
import { usePathname, useRouter } from "next/navigation";
import {
    DefaultChatTransport,
    lastAssistantMessageIsCompleteWithApprovalResponses,
    type UIMessage
} from "ai";
import {
    Fragment,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode
} from "react";
import {
    cn,
    Button,
    Dialog,
    Skeleton,
    CopyIcon,
    useCopied,
    useToast,
    DialogTitle,
    DialogContent,
    DropdownMenu,
    DropdownMenuItem,
    DropdownMenuContent,
    DropdownMenuTrigger
} from "@polaris/ui";
import {
    Copy,
    Cpu,
    Gauge,
    FileText,
    GitBranchPlus,
    History,
    Undo2,
    Ghost,
    Maximize2,
    MoreHorizontal,
    Settings2,
    PanelLeftClose,
    PanelLeftOpen,
    Paperclip,
    Pencil,
    Plus,
    Reply,
    Bookmark,
    Share2,
    Square,
    SquarePen,
    Volume2,
    Wrench,
    BookmarkPlus,
    Brain,
    ChartPie,
    CircleHelp,
    Download,
    Eraser,
    Minimize2,
    SquareSlash,
    Target,
    MessageCircleQuestion,
    ScrollText,
    Zap,
    Sparkles,
    RotateCw,
    SlidersHorizontal,
    X,
    Webhook,
    Clapperboard,
    Image as ImageIcon
} from "lucide-react";
import * as polarGoal from "@/components/polar/polar-goal";
import * as polarBtw from "@/components/polar/polar-btw";
import * as btw from "@/lib/polar/btw";
import * as goals from "@/lib/polar/goals";
import { PolarThreads } from "@/components/polar/polar-threads";
import { usePageNavDrawer } from "@/components/page-nav-drawer";
import * as toolPrefs from "@/components/polar/tool-prefs";
import { PolarCodeView, PolarModeSwitch, usePolarCode } from "@/components/polar/polar-code";
import type { PolarCodeTask } from "@/lib/polar/code-task";
import {
    refusalOf,
    UPLOAD_ERRORS,
    uploadFile,
    type UploadError
} from "@/components/polar/polar-uploads";
import { writeClipboardText } from "@polaris/ui/clipboard";

export { refusalOf };
import * as polarRuns from "@/components/polar/polar-runs";
import * as polarCompare from "@/components/polar/polar-compare";
import * as polarSubagents from "@/components/polar/polar-subagents";
import * as subagentShared from "@/lib/polar/subagents/shared";
import * as subagentSizing from "@/lib/polar/subagents/sizing";
import * as polarShared from "@/lib/polar/shared";
import * as polarSlash from "@/lib/polar/slash";
import type { MenuAnswer } from "@/lib/polar/menu/rows";
import { activeMentions, addMention, mentionsSchema, mentionToken, type Mention } from "@/lib/polar/menu/mentions";
import * as enigmaSlash from "@/lib/polar/enigma-slash";
import * as settingsPath from "@/lib/polar/settings-path";
import { REPLY_PARAM } from "@/lib/notifications/view-subject";
import { PaneActions, takeHanded, usePolarPane } from "@/components/polar/workbench/pane";
import { REPLY_TO_KEY, SIDEBAR_KEY, THREAD_KEY, readStored, writeStored } from "@/lib/polar/stored";
import { useWide } from "@/components/polar/use-wide";
import * as droppedItems from "@/lib/polar/dropped-items";
import * as polarCommands from "@/components/polar/polar-commands";
import { usePolarSidebar } from "@/components/polar/use-polar-sidebar";
import type { MenuGroupId } from "@/lib/polar/menu/rows";
import type { MenuOption } from "@/components/polar/menu/composer-menu";
import { useComposerMenu } from "@/components/polar/menu/use-composer-menu";
import { useConversationServers, useDraftMentions } from "@/components/polar/menu/menu-store";
import type { SuggestionListItem } from "@/components/rich-text/suggestion-list";
import { Shimmer } from "@/components/polar/elements/shimmer";
import { BusyVerb } from "@/components/polar/elements/busy-verb";
import { BusyTip } from "@/components/polar/elements/busy-tip";
import { Work } from "@/components/polar/elements/work";
import { Reasoning } from "@/components/polar/elements/reasoning";
import { joinThoughts, thoughtLine } from "@/lib/polar/thoughts";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PlanUsagePopover } from "@/components/polar/plan-usage/plan-usage-popover";
import { UsageDialog } from "@/components/polar/polar-usage";
import { useConfirm } from "@/components/confirm-dialog";
import {
    ContextBar,
    ContextRing,
    ContextDialog,
    CompactionDivider
} from "@/components/polar/polar-context";
import {
    AnswerSpendLine,
    answerSpendOf,
    polarDisplayStore,
    usePolarDisplay,
    runConfigCommand
} from "@/components/polar/polar-display";
import {
    compactionOf,
    contextUsed,
    estimateTokens,
    contextWindowOf,
    compactBeforeSending,
    outgrownSend,
    sendableMessages,
    summaryOf
} from "@/lib/polar/compaction";
import type { ToolState } from "@/components/polar/elements/tool";
import { ActionGroupView } from "@/components/polar/actions/action-group";
import { seenTimes } from "@/components/polar/actions/action-clock";
import { avatarStateFor } from "@/components/polar/motion/avatar-engine";
import { PolarAvatar, usePolarOnline } from "@/components/polar/motion/polar-avatar";
import { ThinkingOrb } from "@/components/polar/motion/thinking-orb";
import { orbForActivity } from "@/components/polar/motion/orb-activity";
import { Suggestion, Suggestions } from "@/components/polar/elements/suggestion";
import { usePhraseMoment } from "@/components/polar/use-phrase-moment";
import { useDecorationSeason } from "@/components/seasonal/season-context";
import * as greeting from "@/lib/polar/greeting";
import { askGroupOf, asksFor } from "@/lib/polar/screen-asks";
import { WebSources } from "@/components/polar/elements/sources";
import { citeSources, isWebTool, sourcesOf, webCallsOf, webStepOf } from "@/lib/polar/web-sources";
import { answered, answeredNothing, showsFailure, showsNothingYet } from "@/lib/polar/unanswered";
import { askAnswered, isAskPart, pendingAsk, POLAR_ASK_TOOL } from "@/lib/polar/ask";
import { AskChip, PolarAskBar } from "@/components/polar/polar-ask";
import {
    formOf,
    formRepliesIn,
    formReplyText,
    isFormPart,
    type FormValues
} from "@/lib/polar/forms";
import { PolarFormView } from "@/components/polar/polar-form";
import { AgentOfferCard } from "@/components/polar/agent-offer-card";
import { agentOfferOf, POLAR_OFFER_AGENT_TOOL } from "@/lib/polar/agent-offer";
import { withoutPseudoToolCalls } from "@/lib/polar/pseudo-tools";
import { repoStepOf } from "@/lib/polar/code-host";
import { chatOnOpen } from "@/lib/polar/open-chat";
import {
    noBrowserIn,
    browserStepOf,
    SIGN_IN_TOOL,
    isBrowserTool,
    ALWAYS_SITE_REASON,
    ALWAYS_SUBDOMAINS_REASON
} from "@/lib/polar/browser-steps";
import { GithubAppGapNotice, gapIdentity, gapsOf } from "@/components/github-app-gap";
import { READ_TOOL } from "@/lib/polar/web-sources";
import { SiteBatchConfirmation } from "@/components/polar/elements/site-batch-confirmation";
import { useTrustAllowed } from "@/components/polar/permission-mode-switch";
import { approvalSiteOf, failureOf, siteBatchOf } from "@/lib/polar/approval-site";
import { normalizeDomainPattern } from "@/lib/polar/permission-mode";
import { Queue, QueueItem, QueueSection } from "@/components/polar/elements/queue";
import { learnPath, pathThrough, versionsOf, type VersionTree } from "@/lib/polar/versions";
import { AttachmentList, type AttachmentData } from "@/components/polar/elements/attachments";
import {
    ModelSelector,
    type ModelSelectorProvider
} from "@/components/polar/elements/model-selector";
import {
    clampIntelligence,
    effortControl,
    readEffortMemory,
    recallEffort,
    rememberEffort
} from "@/lib/polar/effort";
import { ConversationEmptyState } from "@/components/polar/elements/conversation";
import { PolarThreadFrame, PolarWelcome } from "@/components/polar/polar-layout";
import {
    affectedBy,
    Confirmation,
    type ConfirmationApproval
} from "@/components/polar/elements/confirmation";
import {
    Message,
    MessageAction,
    MessageBranchSelector,
    MessageContent,
    MessageResponse
} from "@/components/polar/elements/message";
import { EditAttached, isMediaPart, MediaPart } from "@/components/polar/media/media-part";
import { MakeChip, parseMake, startMake, takeMake } from "@/components/polar/media/make-chip";
import { PolarComposer, type PolarVoiceKit } from "@/components/polar/polar-composer";
import {
    cleanContextText,
    automaticChoice,
    isAutomatic,
    chatSendRoute,
    queuedPrompt,
    polarAttachmentId,
    POLAR_ATTACHMENT_MOST,
    POLAR_ATTACHMENT_TYPES,
    type Intelligence,
    type ModelChoice,
    type PageContext,
    type SiteContext,
    type QueuedFile,
    type QueuedMessage
} from "@/lib/polar/shared";
import { screenFor } from "@/lib/polar/screen";
import { choiceAfterAnswer } from "@/lib/polar/turn-fallback";
import {
    MessageToolbar,
    useTapToReveal,
    useCompactActions,
    type ToolbarEntry
} from "@/components/polar/message-toolbar";
import { titleWithBadge } from "@/lib/favicon-style";
import {
    isUiPart,
    isVisualPart,
    visualBeingWritten,
    visualOf,
    visualPartMarkdown
} from "@/lib/polar/visuals";
import { UiTreeView } from "@/components/polar/visuals/ui-tree-view";
import {
    drewWeather,
    isWeatherResult,
    drawnLists,
    weatherVisualOf
} from "@/lib/polar/tool-results";
import { appCallOf } from "@/lib/polar/connectors/app-shared";
import { appNotesOf } from "@/components/polar/visuals/app-notes";
import { ConnectorApp } from "@/components/polar/visuals/connector-app";
import { PolarVisualView, VisualDrawing } from "@/components/polar/visuals/visual-view";
import { NO_VOICE, type VoiceAvailability } from "@/lib/polar/voice-call";
import { PolarShareDialog } from "@/components/polar/polar-sharing";
import type { PolarMark } from "@/lib/polar/answer-feedback";
import type { PolarRefine } from "@/lib/polar/prompt";
import * as answerActions from "@/components/polar/polar-answer-actions";
import { PolarCall } from "@/components/polar/polar-call";
import { ComputerCard } from "@/components/polar/computer/computer-card";
import { PolarBarHead, usePolarBar } from "@/components/polar/computer/polar-bar";
import { readsImages } from "@/lib/polar/router/capabilities";
import type { VoiceNotice } from "@/components/polar/polar-voice";
import {
    SkillTrialBar,
    trialFromAddress,
    type SkillTrial
} from "@/components/polar/polar-skill-trial";
import { AgentBar, type ChatAgent } from "@/components/polar/polar-agent-bar";
import { usePolarGroup } from "@/components/polar/use-polar-group";
import { agentNameAction } from "@/app/(app)/polar/settings/agents-actions";
import { useAnnounceWrites } from "@/lib/polar/tool-changes";
import { listsCodeSessions } from "@/lib/polar/code-history";
import { sendFetch } from "@/lib/polar/send-fetch";
import { SentWords } from "@/components/polar/sent-words";
import { useViewSubject } from "@/components/notifications/presence-reporter";
import { sessionViewSubject } from "@/lib/notifications/view-subject";
import { PickedChips } from "@/components/preview/picked-chips";
import { PreviewPickContext } from "@/components/preview/use-preview-picker";
import {
    tryChoice,
    tryKeyOwnerOf,
    tryPayerOf,
    tryProviderOf,
    withoutTry
} from "@/lib/polar/try-provider";
import { pickedContext, PICKS_MAX, type PickedElement } from "@/lib/agents/preview-picker";
import {
    PolarContext,
    onPolarChat,
    reloaded,
    takePanelCameBack,
    type ExtraContext,
    type PolarServerBinding
} from "@/components/polar/polar-state";

// The shell's side of Polar lives in `./polar-state`, so a page never loads the
// chat to draw a closed panel. Re-exported for the callers that import it here.
export {
    onPolarChat,
    PolarAside,
    PolarProvider,
    PolarRecord,
    PolarToggle,
    resetReloadForTests,
    usePolar,
    usePolarAllowed,
    usePolarContext,
    usePolarOptional,
    type PolarServerBinding
} from "@/components/polar/polar-state";

// ---------------------------------------------------------------------------
// Page context
// ---------------------------------------------------------------------------

type PolarMood = "idle" | "thinking" | "listening" | "speaking" | "done" | "trouble";

/** Route, title and the ids the URL names, everywhere. */
export function pageContextFrom(
    pathname: string,
    title: string,
    extra: ExtraContext | null
): PageContext {
    const segments = pathname.split("/").filter(Boolean);
    const ids: Record<string, string> = {};
    for (let index = 1; index < segments.length; index++) {
        let value: string;
        try {
            value = decodeURIComponent(segments[index] ?? "");
        } catch {
            continue;
        }
        // An id carries a digit (a uuid, a number, `lirio-0`); a word such as
        // `settings` is a section, which the route already says.
        if (/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(value) && /\d/.test(value)) {
            ids[(segments[index - 1] ?? `part${index}`).slice(0, 40)] = value;
        }
    }
    // Cleaned here as the route cleans it, so a name made only of characters it
    // strips drops out of the context instead of refusing the whole message.
    // The address says which app, section and record this is; a screen that
    // knows more (the record's name, a selection) says so with usePolarContext.
    const screen = screenFor(pathname);
    const declared = extra?.record ?? screen.record;
    const recordId = declared ? cleanContextText(declared.id) : "";
    const recordKind = declared ? cleanContextText(declared.kind) : "";
    const selection = (extra?.selection ?? []).map(cleanContextText).filter(Boolean).slice(0, 20);
    return {
        route: pathname,
        // The tab's title carries what is waiting in front of it ("(1) Chat"),
        // which is the tab's business and not the page's name.
        title: cleanContextText(titleWithBadge(title, null)) || undefined,
        app: screen.app ? cleanContextText(screen.app) || undefined : undefined,
        section: screen.section ? cleanContextText(screen.section) || undefined : undefined,
        ids: Object.keys(ids).length ? ids : undefined,
        record:
            recordId && recordKind
                ? {
                      kind: recordKind,
                      id: recordId,
                      name: cleanContextText(declared?.name ?? "") || undefined
                  }
                : undefined,
        selection: selection.length ? selection : undefined
    };
}

/** The longest prompt another screen may hand Polar through the address. */
const MAX_HANDED_PROMPT = 6000;
/** The scoped chats remembered, newest last, so the oldest can be let go. */
const SCOPES_KEY = "polar.thread.scopes";
const SCOPES_MOST = 30;

/** Where the open chat is remembered: the shared key, or one per scope. */
export function scopedThreadKey(scope: string | null): string {
    return scope ? `${THREAD_KEY}:${scope}` : THREAD_KEY;
}

/** The chat to come back to: this tab's own first, so a chat opened in another
 *  tab or window (/polar on its own beside this page) never takes over the
 *  side panel when it opens again; the browser's shared one only while this
 *  tab has none. An empty value is this tab having started a new chat. */
export function rememberedThread(key: string): string | null {
    return readStored(key, "session") ?? readStored(key);
}

/** Keeps the open chat for this tab and, for a new tab, for the browser. */
function rememberThread(key: string, id: string): void {
    writeStored(key, id);
    writeStored(key, id, "session");
}

/** Lets go of a remembered chat that no longer opens, wherever it is kept. */
function forgetThread(key: string, id: string): void {
    if (readStored(key) === id) writeStored(key, "");
    if (readStored(key, "session") === id) writeStored(key, "", "session");
}

/** Remember a scoped chat's key, forgetting the oldest beyond the most kept:
 *  a tab's key is never asked for again once it closes, so it would stay forever. */
function keepScope(key: string): void {
    let kept: string[] = [];
    try {
        const parsed: unknown = JSON.parse(readStored(SCOPES_KEY) ?? "[]");
        if (Array.isArray(parsed))
            kept = parsed.filter((one): one is string => typeof one === "string");
    } catch {
        kept = [];
    }
    const next = [...kept.filter((one) => one !== key), key];
    for (const old of next.splice(0, Math.max(0, next.length - SCOPES_MOST))) {
        try {
            window.localStorage.removeItem(old);
            window.sessionStorage.removeItem(old);
        } catch {
            // A private window: nothing was kept to let go of.
        }
    }
    writeStored(SCOPES_KEY, JSON.stringify(next));
}

// ---------------------------------------------------------------------------
// The chat
// ---------------------------------------------------------------------------

const CHOICE_KEY = "polar.choice";
/** The level last used on each model (`effort.ts`). */
const EFFORT_KEY = "polar.effort.models";
/** A "Think" switch: off, on. */
const TOGGLE_LEVELS: readonly Intelligence[] = ["fast", "deep"];

function newId(): string {
    return crypto.randomUUID();
}

/** A message's words alone, without the views it drew: what is read aloud. */
function wordsOf(message: UIMessage): string {
    return message.parts
        .map((part) => (part.type === "text" ? withoutPseudoToolCalls(part.text) : ""))
        .join("")
        .trim();
}

/** A message as text: its words, and each view it drew as Markdown. */
function textOf(message: UIMessage): string {
    return message.parts
        .map((part) => {
            if (part.type === "text") return withoutPseudoToolCalls(part.text);
            const visual = visualPartMarkdown(part as never);
            return visual ? `\n\n${visual}\n\n` : "";
        })
        .join("")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

type ToolDescription = {
    title: string;
    writes: boolean;
    destructive: boolean;
    /** False for a tool asked on every call: no "Always allow" on its card. */
    grantable?: boolean;
    connector?: string;
    /** The app it belongs to (`lib/mcp/scope-table.ts`). */
    category?: string;
};
type StoredMessage = UIMessage & { parentId: string | null };

const COMMANDS = polarShared.POLAR_BUILTIN_COMMANDS;
type Command = polarShared.BuiltinCommand;
const COMMAND_ICONS: Record<Command, SuggestionListItem["icon"]> = {
    new: Plus,
    model: Cpu,
    page: FileText,
    file: Paperclip,
    tools: Wrench
};

type Control = polarShared.ControlCommand;
const CONTROLS = polarShared.POLAR_CONTROL_COMMANDS;
const CONTROL_ICONS: Record<Control, SuggestionListItem["icon"]> = {
    clear: Eraser,
    compact: Minimize2,
    context: ChartPie,
    usage: Gauge,
    rename: Pencil,
    export: Download,
    branch: GitBranchPlus,
    temp: Ghost,
    memory: Brain,
    goal: Target,
    resume: History,
    stop: Square,
    copy: Copy,
    btw: MessageCircleQuestion,
    recap: ScrollText,
    config: SlidersHorizontal,
    hooks: Webhook,
    help: CircleHelp
};
/** Control commands that take words after them, so picking one from the list
 *  puts it in the box instead of running it. */
const TAKES_TEXT = new Set<Control>(["rename", "goal", "btw", "config"]);

/** One row of the "/" list: a command of Polar's, one that acts on the chat
 *  itself, or one of the person's own. */
export type SlashMatch =
    | { kind: "builtin"; command: Command }
    | { kind: "control"; command: Control }
    | { kind: "own"; row: polarShared.PolarCommandRow }
    | { kind: "enigma"; command: enigmaSlash.EnigmaSlashCommand };

export { ownCommandIn, shortcutRank } from "@/lib/polar/slash";
const ranked = polarSlash.rankedByShortcut;
const ownCommandIn = polarSlash.ownCommandIn;

/** The "/" commands that match what has been typed, Polar's first, the
 *  person's own after, then Enigma's that a chat can run (one sharing a name
 *  above steps aside), or none once the token has a space in it (a command
 *  with words after it is a message). */
export function slashMatches(
    input: string,
    own: readonly polarShared.PolarCommandRow[] = [],
    enigma: readonly enigmaSlash.EnigmaSlashCommand[] = []
): SlashMatch[] {
    if (!input.startsWith("/") || /\s/.test(input)) return [];
    const query = input.slice(1).toLowerCase();
    return [
        ...ranked(COMMANDS, (command) => command, query).map((command): SlashMatch => ({
            kind: "builtin",
            command
        })),
        ...ranked(CONTROLS, (command) => command, query).map((command): SlashMatch => ({
            kind: "control",
            command
        })),
        ...ranked(own, (row) => row.shortcut, query).map((row): SlashMatch => ({
            kind: "own",
            row
        })),
        ...enigmaSlash
            .matchEnigmaCommands(
                input,
                enigma,
                new Set<string>([...COMMANDS, ...CONTROLS, ...own.map((row) => row.shortcut)])
            )
            .map((command): SlashMatch => ({ kind: "enigma", command }))
    ];
}

const NEW_COMMAND = "new-command";

/** A staged file the message cannot go without yet: uploading, or failed. */
function stillStaging(file: AttachmentData): boolean {
    return !!file.pending || !!file.failed;
}

/** The size a file part was sent with, when it was. */
function sizeOf(metadata: unknown): number | undefined {
    const size = (metadata as { polaris?: { size?: unknown } } | undefined)?.polaris?.size;
    return typeof size === "number" && Number.isFinite(size) && size >= 0 ? size : undefined;
}

/** The files a paste carries: `files` where the browser fills it, else the items. */
export function pastedFiles(data: DataTransfer): File[] {
    const files = Array.from(data.files ?? []);
    if (files.length > 0) return files;
    return Array.from(data.items ?? []).flatMap((item) => {
        const file = item.kind === "file" ? item.getAsFile() : null;
        return file ? [file] : [];
    });
}

/** An item dragged in from another app, stored by the server as the caller. */
async function attachItem(item: droppedItems.DroppedItem): Promise<AttachmentData | string> {
    const response = await fetch("/api/polar/attachments/item", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ item })
    }).catch(() => null);
    const body = response
        ? ((await response.json().catch(() => null)) as {
              error?: string;
              file?: { id: string; url: string; filename: string; mediaType: string; size: number };
          } | null)
        : null;
    if (!response?.ok || !body?.file) return body?.error ?? "upload_failed";
    return { ...body.file };
}

const CHAT_SLASH_GROUPS: readonly MenuGroupId[] = ["skills", "prompts", "servers"];
const CHAT_MENTION_GROUPS: readonly MenuGroupId[] = [
    "files",
    "chats",
    "projects",
    "agents",
    "computer",
    "resources",
    "people"
];

/** The references a stored message was sent with. */
function mentionsOf(message: UIMessage): Mention[] {
    const kept = (message.metadata as { mentions?: unknown } | undefined)?.mentions;
    return mentionsSchema.catch([]).parse(kept ?? []);
}

/** Null when every reference can be read, else why not; empty when the check
 *  itself could not be made. */
async function checkMentions(mentions: readonly Mention[]): Promise<string | null> {
    const response = await fetch("/api/polar/menu/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mentions })
    }).catch(() => null);
    const data = (await response?.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
    } | null;
    if (response?.ok && data?.ok) return null;
    return data?.message ?? "";
}

/** Whether the chat's model reads images. Automatic picks one that does. */
function chatReadsImages(
    providers: ModelSelectorProvider[] | null,
    choice: ModelChoice | null
): boolean {
    const model = providers
        ?.find((provider) => provider.provider === choice?.provider)
        ?.models.find((entry) => entry.model === choice?.model);
    return (
        !model ||
        (model as { unlisted?: boolean }).unlisted === true ||
        readsImages({
            inputs: (model as { inputs?: string[] }).inputs ?? [],
            attachment: model.attachment ?? false
        })
    );
}

export function PolarChat({
    onClose,
    fullPage = false,
    site,
    chatScope = null,
    onConversation,
    userName = null,
    bar = false
}: {
    onClose?: () => void;
    fullPage?: boolean;
    /** The floating Polar over the computer: compact until opened up. */
    bar?: boolean;
    /** The reader's name, for a greeting that uses it; none leaves those out. */
    userName?: string | null;
    /** A conversation of its own to come back to - the extension's panel, one
     *  per tab - instead of the one every Polar here shares. */
    chatScope?: string | null;
    /**
     * A page outside Polaris standing in for this one: the browser extension's
     * side panel passes the tab somebody allowed (or null while none is), and
     * the Polaris address the chat itself sits on is then nobody's business.
     */
    site?: SiteContext | null;
    /** The conversation on screen as text, each time an answer settles: the
     *  extension's panel keeps a copy for when Polaris does not answer. */
    onConversation?: (conversation: {
        id: string;
        lines: { role: string; text: string }[];
    }) => void;
}) {
    const t = useTranslations("polar");
    const pathname = usePathname();
    // Set when this is a tab of the workbench: the lists are its, the address
    // and the remembered chat are not this one's, and new things open beside.
    const pane = usePolarPane();
    const state = useContext(PolarContext);
    /** Tells the elements of one tab from another's. */
    const inTab = pane ? `-${pane.tab.id}` : "";
    const [threadId, setThreadId] = useState(newId);
    // What a chat opens with. `useChat` makes a new chat for every id, so the
    // messages of a thread being opened go in with its id: set on the chat it
    // had before, they would land on the one being replaced, and the thread
    // opened empty until a second click found its id already in place.
    const [opening, setOpening] = useState<UIMessage[]>([]);
    const [providers, setProviders] = useState<ModelSelectorProvider[] | null>(null);
    const [problems, setProblems] = useState<SourceProblem[]>([]);
    // The routing aliases offered under Automatic (`auto:fast`, a profile's own).
    const [routes, setRoutes] = useState<RouteAliasEntry[]>([]);
    const [tools, setTools] = useState<Record<string, ToolDescription>>({});
    const [isAdmin, setIsAdmin] = useState(false);
    const [spendsDeployment, setSpendsDeployment] = useState(true);
    const [voice, setVoice] = useState<VoiceAvailability>(NO_VOICE);
    /** The mic menu's model: shown at once, stored behind it, put back if the
     *  store refuses. */
    const chooseTranscriber = useCallback((id: string) => {
        let before: string | null = null;
        setVoice((current) => {
            before = current.transcriber;
            return { ...current, transcriber: id };
        });
        void fetch("/api/polar/preferences", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ transcriptionModel: id })
        })
            .then((response) => {
                if (!response.ok) throw new Error(String(response.status));
            })
            .catch(() => {
                setVoice((current) =>
                    current.transcriber === id ? { ...current, transcriber: before } : current
                );
                setVoiceNotice("modelNotSaved");
            });
    }, []);
    const [voiceNotice, setVoiceNotice] = useState<VoiceNotice | null>(null);
    /** Where a call's full screen goes: the chat itself. */
    const [callHost, setCallHost] = useState<HTMLDivElement | null>(null);
    /** What the camera or screen showed when the turn about to go was said. */
    const frameTurn = useRef<string | null>(null);
    const [inCall, setInCall] = useState(false);
    /** This call went on by transcription though live voice was on offer. */
    const [transcribedCall, setTranscribedCall] = useState(false);
    const [choice, setChoice] = useState<ModelChoice | null>(null);
    /** The repository a Code task answered here is about, until another
     *  conversation opens. */
    const [codeTask, setCodeTask] = useState<PolarCodeTask | null>(null);
    /** The conversation belongs to Code: a task Polar answers itself, with or
     *  without a repository, shown in Code where it was asked. */
    const [inCode, setInCode] = useState(false);
    /** A Code task's first message, sent once the new conversation is on screen. */
    const codeOpening = useRef<{ text: string; mentions?: Mention[] } | null>(null);
    const [input, setInput] = useState("");
    const moment = usePhraseMoment();
    // The seasonal event on the reader's screen, for the greeting's words.
    const season = useDecorationSeason();
    const [quote, setQuote] = useState<string | null>(null);
    const [mentions, setMentions] = useDraftMentions(
        pane ? `tab:${pane.tab.id}` : "chat",
        input,
        setInput
    );
    const checkingMentions = useRef(false);
    // Elements picked in a page an answer previews, carried ahead of the next
    // message the way a quote is.
    const [picks, setPicks] = useState<readonly PickedElement[]>([]);
    /** "/page" with the page switched off in settings: the page goes with the
     *  next message only. */
    const pageOnce = useRef(false);
    const [queue, setQueue] = useState<QueuedMessage[]>([]);
    /** The opened chat whose queue waits for the server to say it is not answering. */
    const [queueHeld, setQueueHeld] = useState<string | null>(null);
    // Set while a sent message denies the approvals it answers, so the denial
    // does not start a turn of its own before the message's.
    const denyingForMessage = useRef(false);
    const [editing, setEditing] = useState<string | null>(null);
    // An edit sent while an answer was being written, waiting for it to stop.
    const pendingEdit = useRef<{
        threadId: string;
        id: string;
        /** What was typed, kept as that chat's draft if it is left first. */
        words: string;
        send: () => void;
    } | null>(null);
    const [confirmRewind, rewindDialog] = useConfirm();
    const [files, setFiles] = useState<AttachmentData[]>([]);
    const [fileError, setFileError] = useState<string | null>(null);
    const [dragging, setDragging] = useState(false);
    /** The original of each staged file not yet stored, for a retry. */
    const picked = useRef(new Map<string, File>());
    /** Likewise for items dragged in from another app. */
    const dropped = useRef(new Map<string, droppedItems.DroppedItem>());
    const filesNow = useRef(files);
    filesNow.current = files;
    // The project a new chat is filed under when its first message is sent.
    const [newProject, setNewProject] = useState<string | null>(null);
    const [showHistory, setShowHistory] = useState(fullPage);
    // One question asked of several models, laid out side by side.
    const [comparison, setComparison] = polarCompare.useComparison(fullPage && !pane);
    // A deleted conversation that is open is replaced by a new one.
    const removed = useRef<(id: string) => void>(() => undefined);
    const ownSidebar = usePolarSidebar({
        enabled: showHistory && !pane,
        onRemoved: (id) => removed.current(id)
    });
    const sidebar = pane?.sidebar ?? ownSidebar;
    const [lastApproved, setLastApproved] = useState(false);
    const [stopped, setStopped] = useState<string | null>(null);
    const [collapsed, setCollapsed] = useState(false);
    const [drawer, setDrawer] = useState(false);
    const [modelOpen, setModelOpen] = useState(false);
    const tries = fullPage && (pane?.focused ?? true);
    // A providers table's Test (`try-provider.ts`): the provider the address
    // asked for, read once, and the provider the picker is narrowed to.
    const [tryAsked] = useState(() =>
        tries && typeof window !== "undefined" ? tryProviderOf(window.location.search) : null
    );
    const [tryPayer] = useState(() =>
        tries && typeof window !== "undefined" ? tryPayerOf(window.location.search) : null
    );
    const [tryKeyOwner] = useState(() =>
        tries && typeof window !== "undefined" ? tryKeyOwnerOf(window.location.search) : null
    );
    const tryDone = useRef(false);
    const [tryFocus, setTryFocus] = useState<string | null>(null);
    /** The microphone's needs, shared by Chat's composer and Code's. */
    const voiceKit = useMemo<PolarVoiceKit>(
        () => ({
            voice,
            payer: choice?.payer ?? null,
            onTranscriber: chooseTranscriber,
            isAdmin
        }),
        [voice, choice?.payer, chooseTranscriber, isAdmin]
    );
    // New chats are temporary while this is on: not listed, no memory, deleted
    // when the chat is left. It stays on for the next new chat, as ChatGPT's does.
    const [temporary, setTemporary] = useState(false);
    // A skill opened from the Skills settings to try: only ever in a temporary
    // chat, and let go of once the chat stops being one.
    const [trialSkill, setTrialSkill] = useState<SkillTrial | null>(null);
    // The custom agent this chat answers as; null for plain Polar.
    const [agent, setAgent] = useState<ChatAgent | null>(null);
    useEffect(() => {
        if (!temporary) setTrialSkill(null);
    }, [temporary]);
    // Web search: the administrator's to allow (`webAllowed`, from the server)
    // and this viewer's to switch off; on unless either did. Taken as allowed
    // until the server says otherwise - it was read as "not allowed" before,
    // so a slow or failed models answer showed web search off to everybody.
    // The chat route still drops it for a deployment that turned it off.
    const [webAllowed, setWebAllowed] = useState(true);
    // What this viewer switched off in Polar's settings, kept in step with the
    // settings page while this panel stays open.
    const { prefs } = toolPrefs.useToolPrefs();
    const router = useRouter();
    const commands = polarCommands.usePolarCommands();
    const [commandDraft, setCommandDraft] = useState<polarCommands.CommandDraft | null>(null);
    const [managing, setManaging] = useState(false);
    const [showUsage, setShowUsage] = useState(false);
    const [showContext, setShowContext] = useState(false);
    const [compacting, setCompacting] = useState(false);
    const display = usePolarDisplay();
    /** The model one turn is sent on instead of the chosen one: a command's. */
    const turnChoice = useRef<ModelChoice | null>(null);
    /** How the next answer asked again from its row should change; read once. */
    const refine = useRef<PolarRefine | null>(null);
    /** What the last request actually asked for, so a retry asks the same and a
     *  failure is described against the model that really failed. */
    const sentTurn = useRef<{ refine: PolarRefine | null; model: string | null }>({
        refine: null,
        model: null
    });
    /** This person's marks on the answers of the open chat, by message id. */
    /** The answer a share is being made from. */
    const [sharingFrom, setSharingFrom] = useState<string | null>(null);
    const [sharingChat, setSharingChat] = useState(false);
    const wide = useWide();
    // Chat or Code: Code is Agents sessions, drawn over the chat (which keeps its draft).
    const code = usePolarCode();
    /** The conversation is on screen: in Chat, or in Code for a task Polar
     *  answers itself on a repository, which stays in Code. */
    const threadShown = code.mode === "chat" || inCode;
    // A session on screen is what this tab is watching: its alerts arrive read
    // and ring no device while it stays in front of the reader.
    useViewSubject(
        (pane?.visible ?? true) && code.mode === "code" && !inCode && code.selected
            ? sessionViewSubject(code.selected)
            : null
    );
    const tree = useRef<VersionTree>(new Map());
    const textarea = useRef<HTMLTextAreaElement>(null);
    // Text asked about from a right-click menu: quoted here, once, with the
    // question typed under it when the menu brought one.
    const asked = state?.asked ?? null;
    const drafted = state?.drafted ?? null;
    // The question waiting to go by itself, held until the chat can take it.
    const [toSend, setToSend] = useState<string | null>(null);
    // Whether the chat this panel reopens on has arrived.
    const [reopened, setReopened] = useState(false);
    /** Words were handed to this chat by a screen. */
    const handed = useRef(false);
    /** The record those words are about: it goes with them, not with later messages. */
    const handedPage = useRef<PageContext | null>(null);
    useEffect(() => {
        if (!asked && !drafted) return;
        // Of several on screen, it is for the one being used.
        if (pane && !pane.focused) return;
        // They are for Chat. Left on Code, they filled a new task on the last
        // repository; on a Code task's conversation, they went out with it.
        handed.current = true;
        code.setMode("chat");
        if (codeTask || inCode) startNew();
        if (asked) setQuote(asked);
        if (drafted) setInput(drafted);
        if (drafted && state?.sendDrafted) setToSend(drafted);
        handedPage.current = state?.about
            ? pageContextFrom(pathname, document.title, state.about)
            : null;
        state?.takeAsked();
        textarea.current?.focus();
    }, [asked, drafted, pane?.focused]);
    // Through the composer's own form, so a question sent from outside it meets
    // every check a typed one does; one it refuses stays typed, nothing lost, and
    // one edited while it waited is the person's again.
    useEffect(() => {
        // Sent before a model was chosen, the composer's form drops it without
        // a word and the person has to press Enter for it.
        if (toSend === null || providers === null || !reopened || !choice) return;
        setToSend(null);
        if (input === toSend) textarea.current?.form?.requestSubmit();
    }, [toSend, providers, reopened, choice]);
    const threadKey = scopedThreadKey(chatScope);
    const drawerButton = useRef<HTMLButtonElement>(null);
    // On a narrow full page the chat list opens from the top bar's menu button,
    // where every app keeps it, instead of a button of its own under the bar.
    const openDrawer = useCallback(() => setDrawer(true), []);
    usePageNavDrawer(fullPage && !wide && !pane ? openDrawer : null);
    const composerNext = useRef(false);
    const [, setTreeTick] = useState(0);
    const toast = useToast();

    // The page this person is on, sent as background context and never shown
    // in the composer: whether it goes is the "Share the page you're on"
    // switch in Polar's settings. Polar's own chat is not a page to ask
    // about - "/polar" under Polar is the chat quoting itself.
    const context = useMemo(
        () =>
            site !== undefined
                ? site && { route: pathname, title: site.title, site }
                : onPolarChat(pathname)
                  ? null
                  : pageContextFrom(
                        pathname,
                        typeof document === "undefined" ? "" : document.title,
                        state?.extra ?? null
                    ),
        [pathname, state?.extra, site]
    );
    const pageOn = prefs.pageOn;
    const web = webAllowed && prefs.webOn;
    const toolsOff = prefs.toolsOff;
    const conversationServers = useConversationServers(threadId);
    const serversOff = conversationServers.serversOff(toolPrefs.serversOffOf(prefs, tools));
    const connectorsOn = !prefs.connectorsOff;
    const live = useRef({
        threadId,
        choice,
        context,
        pageOn,
        newProject,
        temporary,
        turnChoice,
        refine,
        sentTurn,
        web,
        toolsOff,
        serversOff,
        connectorsOn,
        trialSkill,
        codeTask,
        agent,
        server: state?.server ?? null
    });
    live.current = {
        threadId,
        choice,
        context,
        pageOn,
        newProject,
        temporary,
        turnChoice,
        refine,
        sentTurn,
        web,
        toolsOff,
        serversOff,
        connectorsOn,
        trialSkill,
        codeTask,
        agent,
        server: state?.server ?? null
    };

    /** The page as it goes with the next turn: null with sharing off. */
    const sharedContext = () =>
        handedPage.current ??
        (live.current.pageOn || pageOnce.current ? live.current.context : null);
    /** The page the message just sent took with it, for its own request only. */
    const pageTurn = useRef<ReturnType<typeof sharedContext>>(null);

    /** The agents added to this chat, for the request that stores it. */
    const groupMembers = useRef<string[]>([]);
    const transport = useMemo(
        () =>
            new DefaultChatTransport({
                api: "/api/polar/chat",
                fetch: sendFetch,
                prepareSendMessagesRequest: ({ messages }) => {
                    // Asked for one answer: the turns after it are plain.
                    const refining = live.current.refine.current;
                    live.current.refine.current = null;
                    const sending = live.current.turnChoice.current ?? live.current.choice;
                    live.current.sentTurn.current = {
                        refine: refining,
                        model: sending?.model ?? null
                    };
                    const context =
                        pageTurn.current ?? (live.current.pageOn ? live.current.context : null);
                    pageTurn.current = null;
                    const frame = frameTurn.current;
                    frameTurn.current = null;
                    return {
                        body: {
                            ...(frame ? { frame } : {}),
                            threadId: live.current.threadId,
                            // The clock this browser runs on, for a person on the automatic zone.
                            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
                            messages: sendableMessages(messages),
                            // A command's model answers its own turn only; the
                            // thread stays on the chosen one.
                            choice: sending,
                            remember: live.current.turnChoice.current === null,
                            context,
                            projectId: live.current.newProject,
                            temporary: live.current.temporary,
                            web: live.current.web,
                            off: live.current.toolsOff,
                            serversOff: live.current.serversOff,
                            connectors: live.current.connectorsOn,
                            views: appNotesOf(messages),
                            make: takeMake(live.current.threadId),
                            trialSkill: live.current.temporary
                                ? (live.current.trialSkill?.trial ?? null)
                                : null,
                            refine: refining,
                            code: live.current.codeTask,
                            agentId: live.current.agent?.id ?? null,
                            members: groupMembers.current,
                            server: live.current.server
                                ? { id: live.current.server.id, root: live.current.server.root }
                                : null,
                            parentId:
                                messages.length > 1
                                    ? (messages[messages.length - 2]?.id ?? null)
                                    : null
                        }
                    };
                }
            }),
        []
    );
    const chat = useChat({
        id: threadId,
        messages: opening,
        transport,
        // Approvals given, or Polar's question answered (`ask.ts`): the turn goes on.
        // Not while a sent message is denying them: that message is the turn.
        sendAutomaticallyWhen: (options) =>
            !denyingForMessage.current &&
            (lastAssistantMessageIsCompleteWithApprovalResponses(options) ||
                askAnswered(options.messages)),
        // An answer keeps running after its chat is left; opening the chat
        // again picks it up where it is (`chat/[id]/stream`).
        resume: true
    });
    // A screen holding its own copy of what a tool just changed refetches it.
    useAnnounceWrites(threadId, chat.messages);
    const busy = chat.status === "submitted" || chat.status === "streaming";
    // A turn pinned to one model that another answered: the picker moves to the
    // model that answered, so it never names one that did not, and the next
    // message goes to what it shows. Only for a turn that ended on this page,
    // never for history opened later.
    const answering = useRef(false);
    useEffect(() => {
        if (busy) {
            answering.current = true;
            return;
        }
        if (!answering.current) return;
        answering.current = false;
        const last = chat.messages.at(-1);
        if (last?.role !== "assistant") return;
        const answeredWith = (last.metadata as { answeredWith?: unknown } | undefined)
            ?.answeredWith;
        setChoice((current) => choiceAfterAnswer(current, answeredWith) ?? current);
    }, [busy, chat.messages]);
    // The chat's subagents: read again when a turn starts or ends, and while
    // any of them works (`polar-subagents.tsx`).
    const subagentState = polarSubagents.useThreadSubagents(threadId, busy ? 1 : 0);
    // The newest answer's subagent budget, for the counter over the composer.
    const agentBudget = useMemo(() => {
        for (let index = chat.messages.length - 1; index >= 0; index -= 1) {
            const part = chat.messages[index]!.parts.find(
                (entry) => entry.type === subagentSizing.BUDGET_PART
            );
            if (part) return subagentSizing.readBudgetPart("data" in part ? part.data : null);
        }
        return null;
    }, [chat.messages]);
    const stopAllSubagents = useCallback(async (): Promise<boolean> => {
        if (!threadId) return false;
        const response = await fetch(`/api/polar/threads/${threadId}/subagents`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "stop" })
        }).catch(() => null);
        void subagentState.reload();
        return Boolean(response?.ok);
    }, [threadId, subagentState]);
    const [openSubagent, setOpenSubagent] = useState<string | null>(null);
    const messagesNow = useRef(0);
    messagesNow.current = chat.messages.length;
    const goalState = polarGoal.usePolarGoal(threadId);
    const side = polarBtw.useSideQuestions(threadId);
    const conversationRef = useRef(onConversation);
    conversationRef.current = onConversation;
    useEffect(() => {
        if (busy || !conversationRef.current) return;
        const lines = chat.messages.map((message) => ({
            role: message.role,
            text: textOf(message)
        }));
        conversationRef.current({ id: threadId, lines });
    }, [busy, threadId, chat.messages]);
    const runMarks = polarRuns.usePolarRuns(showHistory && !pane, busy);
    // In the workbench one list marks every tab: it is told of this one's turns.
    const inPane = pane !== null;
    const wasRunning = useRef(false);
    useEffect(() => {
        if (inPane && wasRunning.current !== busy) polarRuns.runsChanged();
        wasRunning.current = busy;
    }, [inPane, busy]);
    /** The stop button: leaving a chat never stops its answer, this does. */
    const stopAnswer = () =>
        Promise.all([chat.stop(), polarRuns.stopPolarAnswer(live.current.threadId)]);
    const online = usePolarOnline();
    const avatarState = avatarStateFor({ open: true, online, busy });
    // A failure the answer itself carries is drawn with it; the error alone is
    // for a turn that never got an answer to carry one, a dropped connection.
    // An answer already given is not taken back by a later call that broke.
    const lastAnswer = chat.messages.at(-1);
    const looseError =
        chat.error &&
        !polarFailure.messageFailure(lastAnswer) &&
        !(lastAnswer?.role === "assistant" && answered(lastAnswer.parts as never))
            ? chat.error
            : null;
    // Stop pressed, the answer not ended yet: the button says "Stopping...".
    const [stopping, setStopping] = useState(false);
    useEffect(() => {
        if (!busy) setStopping(false);
    }, [busy]);
    /** "Computer" in the tools menu: the same chip "@Computer" leaves. */
    const pointAtComputer = async () => {
        const answer = await fetch("/api/polar/menu?group=computer&q=")
            .then((response) => (response.ok ? (response.json() as Promise<MenuAnswer>) : null))
            .catch(() => null);
        const row = answer?.rows[0];
        if (!row?.ref) {
            toast.show({ title: t("computer.apps.noComputer") });
            return;
        }
        const added = addMention(mentions, row.ref, row.label);
        setMentions(added.mentions);
        setInput((current) => `${current}${current && !current.endsWith(" ") ? " " : ""}${mentionToken(added.mention)} `);
    };
    const stopTurn = () => {
        setStopping(true);
        setStopped(chat.messages.at(-1)?.id ?? null);
        void stopAnswer().catch(() => setStopping(false));
    };
    const waitingApproval = chat.messages
        .at(-1)
        ?.parts.some((part) => "state" in part && part.state === "approval-requested");
    const barState = usePolarBar(bar, {
        messages: chat.messages,
        waiting: !!waitingApproval,
        choice,
        setChoice: (next) => setChoice(next as ModelChoice),
        attach: (sent) => addFiles(sent)
    });
    // Polar's question waiting on an answer; the composer stays in use beside it.
    const waitingAsk = busy ? null : pendingAsk(chat.messages);
    // Forms already answered in this chat, by the call that drew them.
    const formReplies = useMemo(() => formRepliesIn(chat.messages), [chat.messages]);

    // Every message on screen joins the version tree as it appears.
    useEffect(() => {
        learnPath(tree.current, chat.messages);
    }, [chat.messages]);

    // Models and tools: last known choice first, then the server's.
    useEffect(() => {
        try {
            const cached = window.localStorage.getItem(CHOICE_KEY);
            if (cached) setChoice(JSON.parse(cached) as ModelChoice);
        } catch {
            // Nothing remembered.
        }
        fetch("/api/polar/models")
            .then((response) => (response.ok ? response.json() : null))
            .then(
                (
                    data: {
                        providers: ModelSelectorProvider[];
                        problems?: unknown;
                        routes?: RouteAliasEntry[];
                        tools?: Record<string, ToolDescription>;
                        isAdmin: boolean;
                        voice?: VoiceAvailability;
                        spendsDeployment?: boolean;
                        connectors?: boolean;
                        web?: boolean;
                    } | null
                ) => {
                    if (!data) return setProviders([]);
                    setProviders(data.providers);
                    setProblems(readProblems(data.problems));
                    setRoutes(Array.isArray(data.routes) ? data.routes : []);
                    setTools(data.tools ?? {});
                    setIsAdmin(data.isAdmin);
                    setSpendsDeployment(data.spendsDeployment ?? true);
                    setVoice({ ...NO_VOICE, ...data.voice });
                    setWebAllowed(data.web === true);
                    setChoice((current) => {
                        // Automatic stays while there is any model to pick from.
                        if (isAutomatic(current) && data.providers.length > 0) return current;
                        const known = data.providers.some((entry) =>
                            entry.models.some(
                                (model) =>
                                    model.provider === current?.provider &&
                                    model.model === current?.model
                            )
                        );
                        if (current && known) return current;
                        // Nothing picked yet is Automatic, so a model that
                        // cannot answer hands the turn on rather than failing it.
                        return data.providers.length > 0 ? automaticChoice() : null;
                    });
                }
            )
            .catch(() => setProviders([]));
    }, []);
    // How hard it thinks: the steps the picked model offers (`effort.ts`), and
    // the level last used on each model, kept per person in this browser.
    const pickedModel = useMemo(() => {
        if (isAutomatic(choice)) return { provider: "auto", model: "auto", reasoning: true };
        return (providers ?? [])
            .find((entry) => entry.provider === choice?.provider)
            ?.models.find((entry) => entry.model === choice?.model);
    }, [providers, choice]);
    const effort = useMemo(() => effortControl(pickedModel), [pickedModel]);
    const pickModel = useCallback((next: ModelChoice) => {
        const remembered = recallEffort(readEffortMemory(readStored(EFFORT_KEY)), next);
        setChoice(remembered ? { ...next, intelligence: remembered } : next);
    }, []);
    // Test from a providers table: once the models are in, its first model is
    // picked and the picker opens on that provider alone. The request leaves
    // the address so a reload does not open the picker again.
    useEffect(() => {
        if (!providers || !tryAsked || tryDone.current) return;
        tryDone.current = true;
        const { pathname, search, hash } = window.location;
        window.history.replaceState(window.history.state, "", withoutTry(pathname, search, hash));
        const picked = tryChoice(providers, tryAsked, "balanced", tryPayer, tryKeyOwner);
        if (picked) {
            pickModel(picked);
            setTryFocus(tryAsked);
        } else toast.show({ title: t("picker.tryUnavailable") });
        setModelOpen(true);
    }, [providers, tryAsked, tryPayer, tryKeyOwner, pickModel, toast, t]);
    const pickEffort = useCallback(
        (level: Intelligence) => {
            if (!choice) return;
            setChoice({ ...choice, intelligence: level });
            writeStored(
                EFFORT_KEY,
                JSON.stringify(
                    rememberEffort(readEffortMemory(readStored(EFFORT_KEY)), {
                        ...choice,
                        intelligence: level
                    })
                )
            );
        },
        [choice]
    );
    useEffect(() => {
        if (choice) writeStored(CHOICE_KEY, JSON.stringify(polarShared.withoutKeyOwner(choice)));
    }, [choice]);

    // A finished turn moves its conversation to the top of the list, or puts a
    // new one there, so the list is read again once the turn ends.
    const wasBusy = useRef(busy);
    useEffect(() => {
        const ended = wasBusy.current && !busy;
        wasBusy.current = busy;
        if (ended && showHistory) sidebar.refresh(true);
    }, [busy, showHistory, sidebar.refresh]);
    const settled = !busy && chat.messages.length > 0;
    // A new thread is named by its model after the first answer; its title is
    // asked for once, and the placeholder in the list is swapped for it.
    const titled = useRef(new Set<string>());
    const askTitle = (id: string) => {
        if (titled.current.has(id)) return;
        titled.current.add(id);
        fetch(`/api/polar/threads/${id}/title`)
            .then((response) => (response.ok ? response.json() : null))
            .then((data: { title?: unknown } | null) => {
                const title = typeof data?.title === "string" ? data.title : null;
                if (title) sidebar.retitle(id, title);
            })
            .catch(() => undefined);
    };
    useEffect(() => {
        if (!settled) return;
        if (!chat.messages.some((message) => message.role === "assistant")) return;
        askTitle(threadId);
    }, [settled, threadId]);
    // The suggested next message (`lib/polar/suggestions.ts`): asked for once
    // after an answer finishes in this tab, never for one only opened, and
    // shown grayed in the empty composer until Tab takes it, Escape or typing
    // dismisses it, or the next answer replaces it. Voice mode has none.
    const [suggested, setSuggested] = useState<{
        threadId: string;
        answerId: string;
        text: string;
    } | null>(null);
    const suggestionAsked = useRef(new Set<string>());
    const answeredHere = useRef<string | null>(null);
    useEffect(() => {
        if (busy) answeredHere.current = threadId;
    }, [busy, threadId]);
    const newest = settled ? chat.messages.at(-1) : undefined;
    const answerId = newest?.role === "assistant" ? newest.id : null;
    useEffect(() => {
        if (!display.suggestions || inCall || !answerId || chat.status === "error") return;
        if (answeredHere.current !== threadId) return;
        const key = `${threadId}:${answerId}`;
        if (suggestionAsked.current.has(key)) return;
        suggestionAsked.current.add(key);
        const id = threadId;
        fetch(`/api/polar/threads/${id}/suggestion?after=${encodeURIComponent(answerId)}`)
            .then((response) => (response.ok ? response.json() : null))
            .then((data: { suggestion?: unknown } | null) => {
                const text = typeof data?.suggestion === "string" ? data.suggestion.trim() : "";
                if (text) setSuggested({ threadId: id, answerId, text });
            })
            .catch(() => undefined);
    }, [display.suggestions, inCall, answerId, threadId, chat.status]);
    const ghost =
        suggested &&
        suggested.threadId === threadId &&
        suggested.answerId === answerId &&
        display.suggestions &&
        !inCall &&
        !input
            ? suggested.text
            : null;
    const acceptSuggestion = (text: string) => {
        setSuggested(null);
        setInput(text);
        // Into the box with the cursor at its end, ready to edit - never sent.
        requestAnimationFrame(() => {
            const box = textarea.current;
            if (!box) return;
            box.focus();
            box.setSelectionRange(text.length, text.length);
        });
    };
    // Whether the page's sidebar was put away, remembered per browser.
    useEffect(() => setCollapsed(readStored(SIDEBAR_KEY) === "hidden"), []);
    const setSidebarHidden = (hidden: boolean) => {
        setCollapsed(hidden);
        writeStored(SIDEBAR_KEY, hidden ? "hidden" : "shown");
    };
    const saveQueue = useCallback(
        (next: QueuedMessage[]) => {
            setQueue(next);
            if (chat.messages.length === 0) return;
            void fetch(`/api/polar/threads/${live.current.threadId}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ queue: next })
            }).catch(() => undefined);
        },
        [chat.messages.length]
    );

    // An answer being read stops with the chat that shows it.
    useEffect(() => () => answerActions.stopReading(), []);

    // This person's marks on the open chat's answers, read once per chat.
    const { marks, mark: markAnswer } = answerActions.useAnswerMarks({ thread: threadId });

    /** The last answer again: as it was, longer, shorter, or on another model
     *  for this turn only (the chat stays on the one chosen). */
    const regenerateWith = (options: answerActions.RegenerateOptions) => {
        if (!live.current.choice) return;
        answerActions.stopReading();
        refine.current = options.refine ?? null;
        turnChoice.current = options.model
            ? {
                  ...polarShared.withoutKeyOwner(live.current.choice),
                  provider: options.model.provider,
                  model: options.model.model,
                  payer: null
              }
            : null;
        void chat.regenerate();
    };

    // The queue drains one message at a time once a turn has finished.
    useEffect(() => {
        if (busy || compacting || waitingApproval || queue.length === 0 || chat.status === "error")
            return;
        if (queueHeld === threadId || pendingEdit.current) return;
        const [next, ...rest] = queue;
        saveQueue(rest);
        if (next) sendQueued(next);
    }, [busy, compacting, waitingApproval, queue.length, chat.status, queueHeld]);
    polarRuns.useReleaseOnceAnswered(queueHeld, () => setQueueHeld(null));

    // After the queue's drain, which stands aside while this one is waiting.
    useEffect(() => {
        const edit = pendingEdit.current;
        if (!edit || busy) return;
        pendingEdit.current = null;
        if (edit.threadId === threadId) edit.send();
        else keepDraftOf(edit.threadId, edit.words);
    }, [busy, threadId]);

    /** A temporary chat that was written to is deleted as soon as it is left.
     *  `keepalive` lets the request finish while the tab closes; the hourly
     *  sweep removes one whose tab never got to say so. */
    const shown = useRef(0);
    shown.current = chat.messages.length;
    const discardTemporary = useCallback(() => {
        if (!live.current.temporary || shown.current === 0) return;
        void fetch(`/api/polar/threads/${live.current.threadId}`, {
            method: "DELETE",
            keepalive: true
        }).catch(() => undefined);
    }, []);
    /** Once a chat has begun it can no longer become temporary or stop being it: the
     *  header offers what can still be done with it. Both need the saved thread, which
     *  exists by the time an answer does. */
    const chatStarted = chat.messages.length > 0;
    const chatAnswered = chat.messages.some((message) => message.role === "assistant") && !busy;
    const keepTemporary = useCallback(async () => {
        const response = await fetch(`/api/polar/threads/${live.current.threadId}/keep`, {
            method: "POST"
        }).catch(() => null);
        if (!response?.ok) return void toast.show({ title: t("temporary.keepFailed") });
        setTemporary(false);
        toast.show({ title: t("temporary.kept") });
        if (showHistory) sidebar.refresh(true);
    }, [showHistory, sidebar.refresh, t, toast]);
    useEffect(() => {
        window.addEventListener("pagehide", discardTemporary);
        return () => {
            window.removeEventListener("pagehide", discardTemporary);
            discardTemporary();
        };
    }, [discardTemporary]);

    /** Opens a stored conversation. `show` puts it on screen on its own side -
     *  Code for a Code task, else Chat; a reload behind a Code session named in
     *  the address loads it without taking the screen from that session. */
    const openThread = async (
        id: string,
        show = true,
        restoring = false
    ): Promise<"gone" | "failed" | undefined> => {
        setCodeTask(null);
        const response = await keptFetch(`/api/polar/threads/${id}`).catch(() => null);
        // A remembered chat that was deleted, or belongs to another account.
        if (response?.status === 404) {
            forgetThread(threadKey, id);
            return "gone";
        }
        if (!response?.ok) return "failed";
        const { thread } = (await response.json().catch(() => ({}))) as {
            thread?: {
                id: string;
                projectId: string | null;
                messages: StoredMessage[];
                queue: QueuedMessage[];
                choice: ModelChoice | null;
                code?: PolarCodeTask | null;
                agent?: ChatAgent | null;
            };
        };
        // An answer that is not a chat (a proxy page, an older server) opens nothing.
        if (!Array.isArray(thread?.messages)) return "failed";
        // A reopened Code task must not take the chat words were handed to.
        if (restoring && handed.current && thread.code) return;
        // Every stored version goes into the tree; the newest path is shown.
        const next: VersionTree = new Map();
        learnPath(
            next,
            thread.messages,
            new Map(thread.messages.map((message) => [message.id, message.parentId]))
        );
        tree.current = next;
        // A stored thread already has the title it will keep.
        titled.current.add(thread.id);
        discardTemporary();
        setTemporary(false);
        const roots = thread.messages.filter((message) => message.parentId === null);
        const newestRoot = roots.at(-1);
        const shown = newestRoot ? pathThrough(next, [], 0, newestRoot.id) : [];
        setOpening(shown);
        setThreadId(thread.id);
        setNewProject(thread.projectId);
        setAgent(thread.agent ?? null);
        // The thread already open: the same chat, so its messages are set on it.
        if (thread.id === threadId) chat.setMessages(shown);
        setQueue(thread.queue);
        setQueueHeld(thread.queue.length > 0 ? thread.id : null);
        if (thread.choice) setChoice(thread.choice);
        // A Code task reopens in Code with its repository; any other in Chat.
        setCodeTask(thread.code ?? null);
        if (show) {
            setInCode(Boolean(thread.code));
            code.setMode(thread.code ? "code" : "chat");
        }
        setShowHistory(fullPage);
        setDrawer(false);
    };
    /** The chat answers as a custom agent. Set now, so the first message
     *  already goes to it; the name follows, and one that is gone is let go of. */
    const answerAs = (id: string) => {
        setAgent({ id, name: "" });
        void agentNameAction({ id }).then((name) =>
            setAgent((current) => (current?.id === id ? (name ? { id, name } : null) : current))
        );
    };
    // The chat a tab of the workbench is about. Until it is read, and when it
    // could not be, the tab stays that chat's: it is never swapped for a new one.
    const tabThread = pane?.tab.target.kind === "chat" ? pane.tab.target.threadId : null;
    const [tabRead, setTabRead] = useState<"reading" | "gone" | "failed" | null>(
        tabThread ? "reading" : null
    );
    const openTab = () => {
        if (!tabThread) return;
        setTabRead("reading");
        void openThread(tabThread, true, true).then((problem) => {
            setTabRead(problem ?? null);
            if (!problem) setReopened(true);
        });
    };
    // A chat named in the page's address (a shared chat just continued, a
    // chat picked beside the settings) opens once, and the address goes back
    // to plain /polar; `new` starts one, in the project it names if any, and
    // `session` opens a Code session (`new` for a new task).
    // Otherwise opening Polar starts a new chat unless the person chose to
    // continue the last one (`chatOnOpen`); a reload of the view Polar was open
    // in, and the extension's per-tab panel moving between tabs, keep theirs.
    useEffect(() => {
        if (pane) {
            const { target } = pane.tab;
            if (target.kind === "chat") {
                openTab();
                return;
            }
            if (target.kind === "new" && target.projectId) setNewProject(target.projectId);
            // Handed over by the workbench: the address's words, model, agent.
            const handed = takeHanded(pane.tab.id);
            if (handed?.model) setChoice(handed.model);
            if (handed?.prompt) setInput(handed.prompt);
            if (handed?.skill) {
                setTemporary(true);
                setTrialSkill(handed.skill);
            }
            if (handed?.agent) answerAs(handed.agent);
            setReopened(true);
            return;
        }
        const params = fullPage ? new URLSearchParams(window.location.search) : null;
        const named = params?.get("thread") ?? null;
        const fresh = params?.get("new") ?? null;
        const session = params?.get("session") ?? null;
        const trying = trialFromAddress(params?.get("skill") ?? null);
        const withAgent = params?.get("agent") ?? null;
        // A screen handing work over ("Fix with Polar") writes what to ask; it
        // lands in the composer, never sent, so the person reads it first.
        const prompt = params?.get("prompt")?.slice(0, MAX_HANDED_PROMPT) ?? null;
        if (session) {
            // A notification's Reply: the reply box takes the cursor once the
            // session draws.
            if (session !== "new" && params?.get(REPLY_PARAM) === "1")
                writeStored(REPLY_TO_KEY, session, "session");
            window.history.replaceState(null, "", window.location.pathname);
            setInCode(false);
            code.open(session === "new" ? null : session);
        } else if (named || fresh) {
            window.history.replaceState(null, "", window.location.pathname);
            code.setMode("chat");
        }
        if (fresh) {
            startNew(fresh === "1" ? null : fresh);
            // "Use in chat" on a marketplace model: the new chat starts on it.
            const onModel = modelFromAddress(params?.get(CHAT_MODEL_PARAM) ?? null);
            if (onModel) setChoice(onModel);
            if (prompt) setInput(prompt);
            if (trying) {
                setTemporary(true);
                setTrialSkill(trying);
            }
            if (withAgent) answerAs(withAgent);
            setReopened(true);
            return;
        }
        const continueLast = polarDisplayStore.get().reopenLastChat;
        const cameBack = fullPage ? reloaded() : takePanelCameBack();
        const reopen =
            named ??
            chatOnOpen({
                continueLast,
                cameBack,
                perTab: Boolean(chatScope),
                tabThread: readStored(threadKey, "session"),
                lastThread: readStored(threadKey)
            });
        if (reopen) {
            void openThread(reopen, named !== null || session === null, true).finally(() =>
                setReopened(true)
            );
            return;
        }
        setReopened(true);
        if (named || continueLast || cameBack) return;
        // This device's copy of the setting may be behind the account's.
        const first = threadId;
        let gone = false;
        void polarDisplayStore.load().then((settings) => {
            if (gone || !settings.reopenLastChat) return;
            if (live.current.threadId !== first || messagesNow.current > 0) return;
            const last = rememberedThread(threadKey);
            if (last) void openThread(last, session === null, true);
        });
        return () => {
            gone = true;
        };
    }, []);
    // Remembered once it has something in it; a temporary chat is deleted when
    // the page goes, so there is nothing to come back to.
    useEffect(() => {
        if (temporary || chat.messages.length === 0) return;
        if (pane && !pane.focused) return;
        rememberThread(threadKey, threadId);
        if (chatScope) keepScope(threadKey);
    }, [threadId, temporary, chat.messages.length]);

    // Only in the workbench, where a tab says which chat it holds before that
    // chat is read. A private chat leaves nothing behind.
    useKeptDraft(
        !pane || temporary
            ? null
            : tabThread
              ? `chat:${tabThread}`
              : chat.messages.length === 0
                ? newDraftKey("chat", pane.tab.id)
                : `chat:${threadId}`,
        input,
        setInput
    );

    // The tab names what is on screen. A new chat becomes that chat with its
    // first message; a temporary one stays "new", with nothing to come back to.
    const started = chat.messages.length > 0;
    const become = pane?.become;
    useEffect(() => {
        if (!become || !reopened) return;
        if (threadShown && tabThread === threadId && !temporary) return;
        if (threadShown)
            become(
                started && !temporary
                    ? { kind: "chat", threadId }
                    : { kind: "new", mode: code.mode, projectId: newProject }
            );
        else if (code.selected) become({ kind: "session", sessionId: code.selected });
        else become({ kind: "new", mode: "code" });
    }, [
        become,
        reopened,
        threadShown,
        started,
        temporary,
        threadId,
        code.mode,
        code.selected,
        newProject
    ]);

    /** Empties the composer's files, letting go of their local previews. */
    const clearFiles = () => {
        for (const file of filesNow.current) if (file.preview) URL.revokeObjectURL(file.preview);
        picked.current.clear();
        setFiles([]);
        setFileError(null);
    };

    useEffect(
        () => () => {
            for (const file of filesNow.current)
                if (file.preview) URL.revokeObjectURL(file.preview);
        },
        []
    );

    removed.current = (id) => {
        if (id === threadId) startNew();
        setComparison((current) => {
            const columns = current?.columns.filter((column) => column.threadId !== id) ?? [];
            return current && columns.length > 0 ? { ...current, columns } : null;
        });
    };

    const startNew = (projectId: string | null = null) => {
        // Lets go of the answer on screen; it keeps running on the server.
        void chat.stop();
        setComparison(null);
        discardTemporary();
        setNewProject(projectId);
        setCodeTask(null);
        setAgent(null);
        setInCode(false);
        if (projectId) sidebar.openProject(projectId);
        tree.current = new Map();
        setOpening([]);
        setThreadId(newId());
        rememberThread(threadKey, "");
        setQueue([]);
        setInput("");
        setQuote(null);
        setPicks([]);
        clearFiles();
        setEditing(null);
        composerNext.current = drawer;
        setDrawer(false);
        setShowHistory(fullPage);
        textarea.current?.focus();
    };

    /**
     * Rewinds the conversation to one of the reader's messages, as Claude
     * Code's "Restore conversation" does: everything from it on leaves the
     * screen and its text goes back into the box to send again or change.
     * Nothing is deleted - what is stored stays until the next message is
     * sent, and then remains in the tree as the earlier version, the same as
     * an edit's.
     */
    const rewindTo = async (message: UIMessage) => {
        if (busy || waitingApproval) return;
        const ok = await confirmRewind({
            title: t("rewind.title"),
            description: t("rewind.description"),
            confirmLabel: t("rewind.confirm")
        });
        if (!ok) return;
        const at = chat.messages.findIndex((entry) => entry.id === message.id);
        if (at < 0) return;
        setEditing(null);
        setQuote(null);
        chat.setMessages(chat.messages.slice(0, at));
        setInput(textOf(message));
        setMentions(mentionsOf(message));
        textarea.current?.focus();
    };

    /** Copies the path up to a message into a new conversation and opens it. */
    const branchFrom = async (messageId: string) => {
        const from = live.current.threadId;
        const response = await fetch(`/api/polar/threads/${from}/branch`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ messageId })
        }).catch(() => null);
        const data = response?.ok
            ? ((await response.json().catch(() => null)) as { thread?: { id: string } } | null)
            : null;
        if (!data?.thread) {
            toast.show({ title: t("errors.branchFailed") });
            return;
        }
        if (showHistory) sidebar.refresh(true);
        if (pane) return pane.open({ kind: "chat", threadId: data.thread.id });
        await openThread(data.thread.id);
    };

    /** Uploads one staged file, drawing its progress, and leaves it ready or failed. */
    const upload = (key: string, file: File) =>
        settle(
            key,
            file.name,
            uploadFile(file, (share) =>
                setFiles((current) =>
                    current.map((entry) =>
                        entry.id === key ? { ...entry, progress: share } : entry
                    )
                )
            )
        );

    /** One staged attachment, ready or failed once its store answers. */
    const settle = async (key: string, name: string, storing: Promise<AttachmentData | string>) => {
        const stored = await storing;
        if (typeof stored === "string") {
            const code: UploadError = (UPLOAD_ERRORS as readonly string[]).includes(stored)
                ? (stored as UploadError)
                : "upload_failed";
            const sentence = t(`files.errors.${code}`, { name, most: 10 });
            setFiles((current) =>
                current.map((entry) =>
                    entry.id === key ? { ...entry, pending: false, failed: sentence } : entry
                )
            );
            setFileError(sentence);
            return;
        }
        picked.current.delete(key);
        dropped.current.delete(key);
        // The local preview stays on the thumbnail until the file leaves the
        // composer, so the picture does not blink while the stored one loads.
        setFiles((current) =>
            current.map((entry) =>
                entry.id === key ? { ...stored, id: entry.id, preview: entry.preview } : entry
            )
        );
    };

    const addFiles = (chosen: File[]) => {
        const refused: string[] = [];
        const accepted = chosen.filter((file) => {
            const refusal = refusalOf(file);
            if (refusal) refused.push(t(`files.errors.${refusal}`, { name: file.name, most: 10 }));
            return !refusal;
        });
        const room = Math.max(0, POLAR_ATTACHMENT_MOST - files.length);
        if (accepted.length > room)
            refused.push(t("files.tooMany", { most: POLAR_ATTACHMENT_MOST }));
        setFileError(refused.length > 0 ? refused.join(" ") : null);
        for (const file of accepted.slice(0, room)) {
            const key = newId();
            const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
            picked.current.set(key, file);
            setFiles((current) => [
                ...current,
                {
                    id: key,
                    url: "",
                    filename: file.name,
                    mediaType: file.type,
                    size: file.size,
                    pending: true,
                    progress: 0,
                    preview
                }
            ]);
            void upload(key, file);
        }
    };

    /** Things dragged in from Mail, Drive or Chat, each stored by the server. */
    const addItems = (items: droppedItems.DroppedItem[]) => {
        const room = Math.max(0, POLAR_ATTACHMENT_MOST - filesNow.current.length);
        setFileError(
            items.length > room ? t("files.tooMany", { most: POLAR_ATTACHMENT_MOST }) : null
        );
        for (const item of items.slice(0, room)) {
            const key = newId();
            const name = droppedItems.itemLabel(item);
            dropped.current.set(key, item);
            setFiles((current) => [
                ...current,
                {
                    id: key,
                    url: "",
                    filename: name,
                    mediaType: "",
                    size: 0,
                    pending: true,
                    progress: 0
                }
            ]);
            void settle(key, name, attachItem(item));
        }
    };

    /** A drop of files from the computer or of items from an app, anywhere on the chat. */
    const droppable = (types: readonly string[]) =>
        !noKeys && (types.includes("Files") || droppedItems.carriesItems(types));
    const dropHandlers = {
        // Code's composer takes no files: a drop there must not land, unseen,
        // on the chat kept mounted underneath.
        onDragOver: (event: React.DragEvent) => {
            if (!threadShown) return;
            if (!droppable(Array.from(event.dataTransfer.types))) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            setDragging(true);
        },
        onDragLeave: (event: React.DragEvent) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                setDragging(false);
        },
        onDrop: (event: React.DragEvent) => {
            const types = Array.from(event.dataTransfer.types);
            if (!threadShown || !droppable(types)) return;
            event.preventDefault();
            setDragging(false);
            const items = droppedItems.carriesItems(types)
                ? droppedItems.readDraggedItems(event.dataTransfer)
                : null;
            if (items) addItems(items);
            else if (types.includes("Files")) addFiles(Array.from(event.dataTransfer.files));
        }
    };

    const retryFile = (file: AttachmentData) => {
        const item = dropped.current.get(file.id);
        if (item) {
            setFileError(null);
            setFiles((current) =>
                current.map((entry) =>
                    entry.id === file.id ? { ...entry, pending: true, failed: undefined } : entry
                )
            );
            void settle(file.id, droppedItems.itemLabel(item), attachItem(item));
            return;
        }
        const original = picked.current.get(file.id);
        if (!original) return;
        setFileError(null);
        setFiles((current) =>
            current.map((entry) =>
                entry.id === file.id
                    ? { ...entry, pending: true, progress: 0, failed: undefined }
                    : entry
            )
        );
        void upload(file.id, original);
    };

    const removeFile = (file: AttachmentData) => {
        setFiles((current) => current.filter((entry) => entry.id !== file.id));
        if (file.preview) URL.revokeObjectURL(file.preview);
        picked.current.delete(file.id);
        dropped.current.delete(file.id);
        const stored = file.pending ? null : polarAttachmentId(file.url);
        if (stored) {
            void fetch(`/api/polar/attachments/${encodeURIComponent(stored)}`, {
                method: "DELETE"
            }).catch(() => undefined);
        }
    };

    // The failed turn again, as it was asked: a longer or shorter answer stays one.
    const retryTurn = () => {
        refine.current = sentTurn.current.refine;
        void chat.regenerate();
    };
    /** The model the newest failure happened on, when this tab sent it. */
    const failedOn = (newest: boolean) =>
        (newest ? sentTurn.current.model : null) ?? choice?.model ?? null;

    // Asks again on another model, from a failure's "try with" offer.
    const tryWith = (model: { provider: string; model: string }) => {
        if (!choice) return;
        const next: ModelChoice = {
            ...polarShared.withoutKeyOwner(choice),
            provider: model.provider,
            model: model.model,
            payer: null
        };
        // Read by the transport on this very send, before the state below has rendered.
        live.current = { ...live.current, choice: next };
        setChoice(next);
        turnChoice.current = null;
        void chat.regenerate();
    };

    const switchVersion = (index: number, version: string) => {
        if (busy) return;
        chat.setMessages(pathThrough(tree.current, chat.messages, index, version));
        setTreeTick((tick) => tick + 1);
    };

    /** What a "/" command does, whether it was typed whole or picked from the list. */
    const runCommand = (command: Command) => {
        setInput("");
        if (command === "new") return startNew();
        if (command === "page") {
            if (!context) return void toast.show({ title: t("context.none") });
            pageOnce.current = true;
            return void toast.show({ title: t("context.attached") });
        }
        if (command === "model") return setModelOpen(true);
        if (command === "file") {
            return document
                .getElementById(`${fullPage ? "polar-attach-page" : "polar-attach"}${inTab}`)
                ?.querySelector<HTMLButtonElement>("[data-polar-attach]")
                ?.click();
        }
        if (command === "tools" && choice && !busy) {
            turnChoice.current = null;
            void chat.sendMessage(withScreen({ text: t("slash.toolsPrompt") }));
        }
    };

    /** Summarizes the conversation so far into a marker the next turns send
     *  instead of the history. True once the marker is in. */
    const compact = async (instructions: string | null, auto: boolean): Promise<boolean> => {
        const leaf = chat.messages.at(-1);
        const current = live.current.choice;
        if (!leaf || !current || compactionOf(leaf)) {
            if (!auto) toast.show({ title: t("compact.nothing") });
            return false;
        }
        setCompacting(true);
        const response = await fetch(`/api/polar/threads/${live.current.threadId}/compact`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ messageId: leaf.id, choice: current, instructions, auto })
        }).catch(() => null);
        const data = (await response?.json().catch(() => null)) as {
            message?: UIMessage;
            error?: string;
        } | null;
        setCompacting(false);
        if (!response?.ok || !data?.message) {
            toast.show({
                title: t(data?.error === "nothing" ? "compact.nothing" : "compact.failed")
            });
            return false;
        }
        chat.setMessages([...chat.messages, data.message]);
        return true;
    };

    /** Sends a turn, compacting the chat first when this turn would bring it
     *  near the model's window and the person has automatic compaction on. */
    /** The message with the screen it is asked on, kept for later turns. */
    const withScreen = (message: Parameters<typeof chat.sendMessage>[0]) => {
        if (!message || !("text" in message)) return message;
        const screen = sharedContext();
        pageOnce.current = false;
        handedPage.current = null;
        pageTurn.current = screen;
        return screen
            ? {
                  ...message,
                  metadata: { ...((message.metadata as object | undefined) ?? {}), screen }
              }
            : message;
    };
    /** A message whose chat was left before it could go, put in that chat's queue. */
    const queueIn = async (id: string, message: Parameters<typeof chat.sendMessage>[0]) => {
        if (!message || !("text" in message)) return;
        const files = (("files" in message ? message.files : undefined) ?? []) as Parameters<
            typeof queuedFileOf
        >[0][];
        const row: QueuedMessage = {
            id: newId(),
            text: (message.text ?? "").slice(0, 20_000),
            ...(files.length > 0 ? { files: files.map(queuedFileOf) } : {})
        };
        // The stored queue: the one on screen is the other chat's by now.
        const stored = await fetch(`/api/polar/threads/${id}`).catch(() => null);
        const body = stored?.ok
            ? ((await stored.json().catch(() => null)) as {
                  thread?: { queue?: QueuedMessage[] };
              } | null)
            : null;
        if (!body?.thread?.queue) return;
        await fetch(`/api/polar/threads/${id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ queue: [row, ...body.thread.queue] })
        }).catch(() => undefined);
    };
    const sendWithRoom = (message: Parameters<typeof chat.sendMessage>[0]) =>
        compactBeforeSending({
            used: contextUsed(chat.messages),
            draft: estimateTokens(message && "text" in message ? (message.text ?? "") : ""),
            window: windowOf(providers, live.current.choice),
            enabled: display.autoCompact,
            outgrown: outgrownSend(chat.messages),
            compact: () => compact(null, true),
            send: () => chat.sendMessage(withScreen(message)),
            left: () => live.current.threadId !== threadId,
            keep: () => queueIn(threadId, message)
        });

    /** Renames the open chat, shown in the list at once and put back if refused. */
    const renameChat = async (typed: string) => {
        const title = polarShared.threadTitleSchema.safeParse(typed);
        if (!title.success) {
            toast.show({ title: t("control.renameHow") });
            return;
        }
        const id = live.current.threadId;
        sidebar.retitle(id, title.data);
        const response = await fetch(`/api/polar/threads/${id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: title.data })
        }).catch(() => null);
        if (response?.ok) return void toast.show({ title: t("control.renamed") });
        sidebar.refresh(true);
        toast.show({ title: t("control.renameFailed") });
    };

    /** Sends a turn on the chat's goal: the one that sets it, or one that
     *  keeps it going (`goals.ts`). The server admits it only while the goal
     *  has turns and time left. */
    const sendGoalTurn = (kind: goals.GoalTurn, text: string) => {
        turnChoice.current = null;
        setLastApproved(false);
        void sendWithRoom({ text, metadata: { goal: kind } });
    };

    /** Clears the goal, saying which one went. */
    const clearGoal = async () => {
        const gone = await goalState.clear();
        if (gone === undefined) return void toast.show({ title: t("goal.clearFailed") });
        toast.show(
            gone ? { title: t("goal.cleared"), body: gone.condition } : { title: t("goal.none") }
        );
    };

    /** `/goal`: shows, clears or sets the chat's goal, as Claude Code's does. */
    const runGoal = (rest: string) => {
        const asked = goals.parseGoalCommand(rest);
        const current = goalState.goal;
        if (asked.kind === "clear") return void clearGoal();
        if (asked.kind === "show") {
            if (!current) return void toast.show({ title: t("goal.none") });
            return void toast.show({
                title: t(`goal.state.${polarGoal.goalStateKey(current)}`),
                body: current.condition
            });
        }
        if (asked.kind === "too_long") {
            setInput(`/goal ${rest}`);
            return void toast.show({
                title: t("goal.tooLong", { max: goals.GOAL_CONDITION_MAX })
            });
        }
        if (!choice || busy || compacting || waitingApproval) {
            setInput(`/goal ${rest}`);
            return void toast.show({ title: t("control.busy") });
        }
        goalState.begin(asked.condition);
        sendGoalTurn("set", asked.condition);
    };

    /** `/btw` and `/recap`: a side question answered from the chat so far,
     *  with no tools, shown in its own panel and never added to the chat. */
    const askAside = (command: "btw" | "recap", rest: string) => {
        if (command === "btw" && !rest) {
            if (side.reopen()) return;
            setInput("/btw ");
            textarea.current?.focus();
            return void toast.show({ title: t("btw.how") });
        }
        if (command === "recap" && chat.messages.length === 0) {
            return void toast.show({ title: t("control.empty") });
        }
        if (!choice) return void toast.show({ title: t("btw.noModel") });
        void side.ask({
            question: command === "recap" ? btw.POLAR_RECAP_QUESTION : rest,
            shown: command === "recap" ? t("btw.recap") : undefined,
            context: btw.btwContext(chat.messages, busy),
            choice
        });
    };

    /** What a command that acts on the chat itself does. Never sent as text. */
    const runControl = (command: Control, rest: string) => {
        setInput("");
        if (command === "goal") return runGoal(rest);
        if (command === "clear") return startNew();
        if (command === "temp") {
            startNew();
            return setTemporary(!temporary);
        }
        if (command === "memory")
            return settingsPath.openFromChat((href) => router.push(href), "memory");
        if (command === "hooks")
            return settingsPath.openFromChat((href) => router.push(href), "hooks");
        if (command === "context") return setShowContext(true);
        if (command === "config") {
            return void runConfigCommand(rest, t as never).then((done) =>
                done.kind === "open"
                    ? settingsPath.openFromChat((href) => router.push(href), "agents")
                    : toast.show({ title: done.text })
            );
        }
        if (command === "usage") {
            return chat.messages.length === 0 ? setShowUsage(true) : setShowContext(true);
        }
        if (command === "help") {
            setInput("/");
            return textarea.current?.focus();
        }
        if (command === "resume") return setShowHistory(true);
        if (command === "stop") {
            if (!busy) return void toast.show({ title: t("control.notBusy") });
            return void stopAnswer();
        }
        if (command === "copy") {
            const last = [...chat.messages]
                .reverse()
                .find((message) => message.role === "assistant");
            const text = last ? textOf(last) : "";
            if (!text) return void toast.show({ title: t("control.nothingToCopy") });
            return void writeClipboardText(text)
                .then(() => toast.show({ title: t("control.copied") }))
                .catch(() => toast.show({ title: t("control.copyFailed") }));
        }
        // A side question runs beside the turn on its way, never in it.
        if (command === "btw" || command === "recap") return askAside(command, rest);
        if (busy || compacting) return void toast.show({ title: t("control.busy") });
        if (chat.messages.length === 0) return void toast.show({ title: t("control.empty") });
        if (command === "compact") return void compact(rest || null, false);
        if (temporary) return void toast.show({ title: t("control.temporary") });
        if (command === "rename") return void renameChat(rest);
        if (command === "branch") {
            const last = chat.messages.at(-1);
            return last ? void branchFrom(last.id) : undefined;
        }
        if (command === "export") {
            const link = document.createElement("a");
            link.href = `/api/polar/threads/${live.current.threadId}/export?format=markdown`;
            link.download = "";
            link.click();
        }
    };

    // An answer this screen watched finish brings its goal's judgment to the
    // bar, and a not-met one sends the next turn. One read back from history
    // never does: opening a chat does not start work on its own.
    const watchedAnswer = useRef<string | null>(null);
    const judgedAnswer = useRef<string | null>(null);
    useEffect(() => {
        const last = chat.messages.at(-1);
        if (last?.role !== "assistant") return;
        if (busy) {
            watchedAnswer.current = last.id;
            return;
        }
        if (watchedAnswer.current !== last.id || judgedAnswer.current === last.id) return;
        const judged = goals.goalPartOf(last);
        if (!judged) return;
        judgedAnswer.current = last.id;
        goalState.learn(judged);
        if (goals.continuesAfter(judged) && !goalState.isCleared(judged.id) && !chat.error) {
            sendGoalTurn("continue", goals.continuationText(judged));
        }
    }, [busy, chat.messages]);

    const submit = (checked = false) => {
        // "/image a red fox" asks for the picture in one line.
        const making = parseMake(input);
        const raw = making ? making.text : input.trim();
        // A command that acts on the chat runs here, before a person's own
        // command of the same name could: it never reaches the model.
        const control = polarShared.controlCommandIn(raw);
        if (control) return runControl(control.command, control.rest);
        if (compacting) return;
        const ready = files.filter((file) => !file.pending && !file.failed);
        if ((!raw && ready.length === 0) || !choice || files.some(stillStaging)) return;
        if (making) startMake(threadId, making.kind);
        const pointed = activeMentions(input, mentions);
        // Asked about before the box is cleared, so one that can no longer be
        // read costs nothing typed. The send checks again.
        if (pointed.length > 0 && !checked) {
            if (checkingMentions.current) return;
            checkingMentions.current = true;
            return void checkMentions(pointed).then((refusal) => {
                checkingMentions.current = false;
                if (refusal === null) return submitRef.current(true);
                toast.show({ title: refusal || t("menu.checkFailed") });
            });
        }
        const typed = COMMANDS.find((command) => raw === `/${command}`);
        if (typed) return runCommand(typed);
        // One of the person's own: its prompt, with what followed the shortcut,
        // on its model for this turn - unless that model is gone, then the
        // chosen one answers.
        const own = ownCommandIn(raw, commands.commands);
        const body = own ? polarShared.commandText(own.row.prompt, own.rest) : raw;
        const ownChoice =
            own && (polarShared.isAutomatic(own.row.choice) || offered(providers, own.row.choice))
                ? own.row.choice
                : null;
        const quoted = quote ? `${polarShared.quoteBlock(quote)}\n\n${body}` : body;
        const text = picks.length > 0 ? `${pickedContext(picks)}\n\n${quoted}` : quoted;
        const message = {
            text,
            ...(pointed.length > 0 ? { metadata: { mentions: pointed } } : {}),
            files: ready.map((file) => ({
                type: "file" as const,
                mediaType: file.mediaType,
                filename: file.filename,
                url: file.url,
                ...(file.size !== undefined
                    ? { providerMetadata: { polaris: { size: file.size } } }
                    : {})
            }))
        };
        const editAt = editing ? chat.messages.findIndex((entry) => entry.id === editing) : -1;
        const route = chatSendRoute({
            busy,
            waitingApproval: !!waitingApproval,
            queued: queue.length,
            computer: usingComputer(chat.messages),
            editing: editAt >= 0
        });
        // A queued message keeps words and files only.
        if ((route === "queue" || route === "redirect") && pointed.length > 0) {
            toast.show({ title: t("menu.queueBusy") });
            return;
        }
        if (route === "full") {
            // Nothing is dropped without a word: the box keeps what was typed,
            // its quote and its files.
            toast.show({ title: t("queue.full", { count: queue.length }) });
            return;
        }
        setInput("");
        setQuote(null);
        clearFiles();
        if (editing) {
            const id = editing;
            setEditing(null);
            if (editAt >= 0) {
                // The edited message stays in the tree as the earlier version.
                const replace = () => {
                    const at = chat.messages.findIndex((entry) => entry.id === id);
                    turnChoice.current = ownChoice;
                    if (at >= 0) chat.setMessages(chat.messages.slice(0, at));
                    void chat.sendMessage(withScreen(message));
                };
                if (route !== "stop-then-edit") return replace();
                // Read again once stopped: the list has moved on since now.
                pendingEdit.current = {
                    threadId,
                    id,
                    words: temporary ? "" : raw,
                    send: () => {
                        turnChoice.current = ownChoice;
                        chat.setMessages((now) => {
                            const at = now.findIndex((entry) => entry.id === id);
                            return at >= 0 ? now.slice(0, at) : now;
                        });
                        void chat.sendMessage(withScreen(message));
                    }
                };
                return void stopTurn();
            }
        }
        if (route === "queue" || route === "redirect") {
            // The row shows what was typed; what went in front of it (a quote,
            // picked page context) travels beside it, with its files and model.
            const context =
                text === body ? undefined : text.slice(0, text.length - body.length).trimEnd();
            const rows: QueuedMessage[] = [
                {
                    id: newId(),
                    text: raw,
                    ...(context ? { context } : {}),
                    ...(ready.length > 0 ? { files: ready.map(queuedFileOf) } : {}),
                    ...(ownChoice ? { choice: ownChoice } : {})
                }
            ];
            // Stopped so it goes next, and the computer drops what was not done.
            saveQueue(route === "redirect" ? [...rows, ...queue] : [...queue, ...rows]);
            if (route === "redirect") void stopTurn();
            return;
        }
        void (async () => {
            if (route === "deny-then-send") await denyPending();
            setLastApproved(false);
            turnChoice.current = ownChoice;
            void sendWithRoom(message);
        })();
    };

    /**
     * Send while an approval waits (Claude Code / Codex): every action still
     * asking is denied, and the message that follows is the next turn - the
     * denial does not start one of its own. The words reach the model once, as
     * that message (with its files and context): the denial's reason only says
     * one is coming, since a reason repeating them would be read twice.
     */
    const denyPending = async () => {
        const reason = t("queue.deniedReason");
        const asking = (chat.messages.at(-1)?.parts ?? []).flatMap((part) =>
            "state" in part &&
            part.state === "approval-requested" &&
            "approval" in part &&
            part.approval
                ? [(part.approval as { id: string }).id]
                : []
        );
        denyingForMessage.current = true;
        try {
            for (const id of asking)
                await chat.addToolApprovalResponse({ id, approved: false, reason });
        } finally {
            denyingForMessage.current = false;
        }
    };

    /** A queued message, sent as it would have gone when it was typed. */
    const sendQueued = (entry: QueuedMessage) => {
        const own = entry.text ? ownCommandIn(entry.text, commands.commands) : null;
        const body = own ? polarShared.commandText(own.row.prompt, own.rest) : entry.text;
        turnChoice.current = entry.choice ?? null;
        setLastApproved(false);
        void sendWithRoom({
            text: queuedPrompt(entry, body),
            files: (entry.files ?? []).map(filePartOf)
        });
    };

    /**
     * "Send now" on a queued row. Chat has no way into an answer being
     * written, so mid-answer it stops the answer and the row goes next; at an
     * approval the approval is denied with the row as its reason.
     */
    const sendQueuedNow = async (entry: QueuedMessage) => {
        const rest = queue.filter((item) => item.id !== entry.id);
        if (busy) {
            saveQueue([entry, ...rest]);
            return stopTurn();
        }
        saveQueue(rest);
        if (waitingApproval) await denyPending();
        sendQueued(entry);
    };

    /**
     * A Code task Polar answers itself: a new conversation on the model picked
     * for it, about the repository picked for it. Nothing is started on a
     * machine, so it answers as fast as a chat does.
     */
    const startCodeChat = (task: {
        text: string;
        choice: ModelChoice;
        code: PolarCodeTask | null;
        mentions?: Mention[];
    }) => {
        startNew();
        setChoice(task.choice);
        // Set after startNew, which lets go of any task before; the
        // conversation then shows in Code, where it was asked.
        setCodeTask(task.code);
        setInCode(true);
        codeOpening.current = { text: task.text, mentions: task.mentions };
    };
    // Sent once the new conversation and its model are what the request reads.
    useEffect(() => {
        const opening = codeOpening.current;
        if (opening === null || !threadShown || chat.messages.length > 0) return;
        if (live.current.choice === null) return;
        codeOpening.current = null;
        turnChoice.current = null;
        setLastApproved(false);
        void sendWithRoom({
            text: opening.text,
            ...(opening.mentions?.length ? { metadata: { mentions: opening.mentions } } : {})
        });
    });

    /** What was said in voice mode, sent as the next message of this thread. */
    const sendSpoken = async (text: string, frame: string | null = null) => {
        if (!live.current.choice) return;
        if (chat.status === "submitted" || chat.status === "streaming") await stopAnswer();
        turnChoice.current = null;
        setLastApproved(false);
        // The picture goes with this turn alone, and is not kept in the chat.
        frameTurn.current = frame;
        void chat.sendMessage(withScreen({ text }));
    };

    const streamingText =
        chat.status === "streaming" && chat.messages.at(-1)?.parts.at(-1)?.type === "text";
    const mood: PolarMood =
        chat.status === "error"
            ? "trouble"
            : streamingText
              ? "speaking"
              : busy
                ? "thinking"
                : waitingApproval
                  ? "listening"
                  : lastApproved
                    ? "done"
                    : "idle";
    const noKeys = providers !== null && providers.length === 0;
    // Opening Polar is opening it to type: the box takes the cursor on arrival,
    // on another conversation, and when the welcome gives way to the thread
    // (which draws the box anew). Never over a field somebody is in, and not on
    // a touch screen, where it would throw the keyboard over the page.
    const composerLayout = fullPage && !noKeys && chat.messages.length === 0 && !inCall;
    useEffect(() => {
        if (noKeys || (pane && !pane.focused)) return;
        const active = document.activeElement;
        const elsewhere =
            active instanceof HTMLElement &&
            active !== document.body &&
            active !== textarea.current &&
            (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
        if (elsewhere || !window.matchMedia?.("(pointer: fine)").matches) return;
        textarea.current?.focus({ preventScroll: true });
    }, [threadId, composerLayout, noKeys]);
    const lastMessage = chat.messages.at(-1);
    const canCompact = !busy && !compacting && !!lastMessage && !compactionOf(lastMessage);
    // Counted once a render, for the ring, the bar and the dialog.
    const contextNow = contextUsed(chat.messages);
    const draftTokens = estimateTokens(input);
    const commandsFull = commands.commands.length >= polarShared.POLAR_COMMAND_MOST;
    const slashFound = slashMatches(input, commands.commands, commands.enigma.chat);
    const slashItems: SuggestionListItem[] = [
        ...slashFound.map((match): SuggestionListItem =>
            match.kind === "control"
                ? {
                      key: `control:${match.command}`,
                      label: `/${match.command}`,
                      detail: t(`slash.control.${match.command}`),
                      icon: CONTROL_ICONS[match.command],
                      group: t("slash.groups.control")
                  }
                : match.kind === "builtin"
                  ? {
                        key: match.command,
                        label: `/${match.command}`,
                        detail: t(`slash.${match.command}`),
                        icon: COMMAND_ICONS[match.command],
                        group: t("slash.groups.polar")
                    }
                  : match.kind === "enigma"
                    ? {
                          key: `enigma:${match.command.name}`,
                          label: `/${match.command.name}`,
                          detail: match.command.description,
                          icon: Sparkles,
                          group: t("slash.groups.enigma")
                      }
                    : {
                          key: `own:${match.row.id}`,
                          label: `/${match.row.shortcut}`,
                          detail: polarShared.firstLine(match.row.prompt),
                          icon: Zap,
                          group: t("slash.groups.own")
                      }
        ),
        ...(input.startsWith("/") && !/\s/.test(input)
            ? [
                  {
                      key: NEW_COMMAND,
                      label: t("commands.new"),
                      detail: commandsFull
                          ? t("commands.errors.too_many", {
                                most: polarShared.POLAR_COMMAND_MOST
                            })
                          : t("commands.newDetail"),
                      icon: Plus,
                      disabled: commandsFull
                  }
              ]
            : [])
    ];
    const ids = fullPage
        ? {
              input: `polar-input-page${inTab}`,
              slash: `polar-slash-page${inTab}`,
              attach: `polar-attach-page${inTab}`,
              suggestion: `polar-suggestion-page${inTab}`
          }
        : {
              input: "polar-input",
              slash: "polar-slash",
              attach: "polar-attach",
              suggestion: "polar-suggestion"
          };
    const pick = (element: PickedElement) => {
        setPicks((list) => [...list, element].slice(-PICKS_MAX));
        window.setTimeout(() => document.getElementById(ids.input)?.focus(), 0);
    };
    const pickSlash = (index: number) => {
        const key = slashItems[index]?.key;
        if (!key) return;
        if (key === NEW_COMMAND) {
            // What was typed after the "/" is the shortcut it was looking for.
            setCommandDraft({ shortcut: input.slice(1) });
            setInput("");
            return;
        }
        const match = slashFound[index];
        if (match?.kind === "own" || match?.kind === "enigma") {
            // The shortcut goes into the box, and what is typed after it is
            // added to the prompt when the message is sent. Enigma's is sent
            // as typed; the chat's model loads its instructions by name.
            setInput(`/${match.kind === "own" ? match.row.shortcut : match.command.name} `);
            textarea.current?.focus();
            return;
        }
        if (match?.kind === "control") {
            if (TAKES_TEXT.has(match.command)) {
                setInput(`/${match.command} `);
                textarea.current?.focus();
                return;
            }
            return runControl(match.command, "");
        }
        if (match?.kind === "builtin") runCommand(match.command);
    };
    /** Tab on the "/" list: the highlighted command's name goes into the box,
     *  ready to run with Enter, and nothing runs - as in Discord and ChatGPT. */
    const completeSlash = (index: number) => {
        const key = slashItems[index]?.key;
        if (!key) return;
        const match = slashFound[index];
        const name =
            key === NEW_COMMAND || !match
                ? input.slice(1)
                : match.kind === "own"
                  ? match.row.shortcut
                  : match.kind === "enigma"
                    ? match.command.name
                    : match.command;
        // The space after the name closes the list on its own.
        setInput(`/${name}${key === NEW_COMMAND ? "" : " "}`);
        textarea.current?.focus();
    };
    const submitRef = useRef(submit);
    submitRef.current = submit;
    const slashRows: MenuOption[] = slashItems.map((item, index) => ({
        ...item,
        group: item.group ?? slashItems[index - 1]?.group ?? t("slash.groups.polar"),
        run: () => pickSlash(index),
        complete: () => completeSlash(index)
    }));
    // "/image" and "/video": the next message makes one.
    const makeRows: MenuOption[] = (["image", "video"] as const)
        .filter((kind) => `/${kind}`.startsWith(input.toLowerCase()))
        .map((kind) => ({
            key: `make:${kind}`,
            label: `/${kind}`,
            detail: t(kind === "image" ? "media.makeImage" : "media.makeVideo"),
            icon: kind === "image" ? ImageIcon : Clapperboard,
            group: t("slash.groups.polar"),
            run: () => {
                startMake(threadId, kind);
                setInput("");
                textarea.current?.focus();
            },
            complete: () => setInput(`/${kind} `)
        }));
    const group = usePolarGroup(
        agent?.name ? agent.id : null,
        threadId,
        chat.messages.length > 0
    );
    groupMembers.current = group.members.map((member) => member.id);
    const menu = useComposerMenu({
        // In a group, "@" offers who can be asked to answer first.
        members: agent?.name && group.members.length > 0 ? [agent, ...group.members] : undefined,
        value: input,
        onValueChange: (value) => {
            if (value) setSuggested(null);
            setInput(value);
        },
        textarea,
        // A "/" with words after it is a message, so none of these show.
        commands: /^\/\S*$/.test(input) ? [...slashRows, ...makeRows] : [],
        slashGroups: CHAT_SLASH_GROUPS,
        atGroups: CHAT_MENTION_GROUPS,
        mentions,
        onMentions: setMentions,
        servers: conversationServers,
        surface: "chat",
        // Chat sits mounted under Code, so its menu opens only while it is
        // the side on screen.
        enabled: threadShown,
        onAttach: (connectionId, path) => addItems([{ kind: "drive-file", connectionId, path }])
    });
    const onComposerKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        menu.textareaProps.onKeyDown(event);
        if (event.defaultPrevented || menu.open || event.nativeEvent.isComposing || !ghost) return;
        if (event.key === "Tab" && !event.shiftKey) {
            event.preventDefault();
            acceptSuggestion(ghost);
        } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setSuggested(null);
        }
    };
    // Not during a call: the composer, and the call with it, are drawn in a
    // different place on the welcome screen, and the first thing said would
    // otherwise move them - ending that call mid-answer and starting another
    // that never says the answer.
    const welcome = fullPage && !noKeys && chat.messages.length === 0 && !inCall;
    // Built from templates for the reader's own hour, day and what they can
    // reach (`lib/polar/greeting.ts`); the server's render keeps the plain ones.
    const reach = greeting.reachOf(tools, Boolean(pageOn && context));
    const promptKeys = moment
        ? greeting.pickChatPrompts({ ...moment, reach })
        : [...(reach.page ? ["page"] : []), "tools", "explain"];
    const greetingNow = moment
        ? greeting.pickGreeting({ ...moment, name: userName, season })
        : null;
    // Beside a record, what can be asked about it comes first.
    const record = pageOn ? context?.record : undefined;
    const recordGroup = askGroupOf(record?.kind);
    const recordAsks = record?.name && recordGroup ? asksFor(record.kind, false).slice(0, 3) : [];
    const suggestions = (
        <Suggestions>
            {recordAsks.map((entry) => {
                const words = (part: "label" | "draft") =>
                    t(`here.asks.${recordGroup}.${entry.key}.${part}` as "here.open", {
                        name: record?.name ?? ""
                    });
                return (
                    <Suggestion
                        key={entry.key}
                        suggestion={words("label")}
                        onClick={() => {
                            setInput(words("draft"));
                            textarea.current?.focus();
                        }}
                    />
                );
            })}
            {promptKeys.slice(recordAsks.length).map((key) => (
                <Suggestion
                    key={key}
                    suggestion={t(`suggestions.${key}` as "suggestions.tools")}
                    onClick={(text) => {
                        setInput(text);
                        textarea.current?.focus();
                    }}
                />
            ))}
        </Suggestions>
    );
    const chatMode = code.mode === "chat";
    // On a new conversation, Chat and Code type into one draft: the mode can be
    // switched after writing without losing what was written.
    const sharedDraft = useMemo(
        () =>
            chat.messages.length === 0 && !inCode
                ? { value: input, set: setInput, mentions, setMentions }
                : null,
        [chat.messages.length, inCode, input, mentions, setMentions]
    );
    /** A new conversation on the side on screen: a chat, or a Code task. */
    const startNewHere = () => {
        if (pane) return pane.open({ kind: "new", mode: code.mode });
        if (chatMode) return startNew();
        setCodeTask(null);
        setInCode(false);
        code.open(null);
    };
    // The chats on both sides; the Code sessions only on the Code side.
    const threadList = (hide: Parameters<typeof PolarThreads>[0]["hide"]) => (
        <PolarThreads
            sidebar={sidebar}
            activeId={threadShown ? threadId : ""}
            runs={runMarks}
            onOpen={(id) => {
                setComparison(null);
                // The thread decides the side: a Code task opens in Code.
                void openThread(id);
            }}
            onNew={(projectId) => {
                if (projectId === null && !chatMode) {
                    setCodeTask(null);
                    setInCode(false);
                    code.open(null);
                    setDrawer(false);
                    setShowHistory(false);
                    return;
                }
                code.setMode("chat");
                startNew(projectId);
            }}
            hide={hide}
            newLabel={chatMode ? undefined : t("code.newTask")}
            codeReview={code.access !== null && code.access !== "none"}
            code={
                !listsCodeSessions(code.mode, code.access)
                    ? null
                    : {
                          history: code.history,
                          activeId: threadShown ? null : code.selected,
                          canRename: code.access === "manage",
                          onOpen: (id) => {
                              setCodeTask(null);
                              setInCode(false);
                              code.open(id);
                              setDrawer(false);
                              setShowHistory(false);
                          }
                      }
            }
        />
    );
    const sidebarShown = fullPage && wide && !collapsed && !pane;

    const queueView =
        queue.length > 0 ? (
            <Queue className="mb-2">
                <QueueSection label={t("queue.title")}>
                    {queue.map((item, index) => (
                        <QueueItem
                            key={item.id}
                            value={
                                item.text ||
                                (item.files ?? [])
                                    .map((file) => file.filename ?? file.mediaType)
                                    .join(", ")
                            }
                            labels={{
                                menu: t("queue.menu"),
                                sendNow: busy ? t("queue.stopAndSend") : t("queue.sendNow"),
                                edit: t("queue.editAction"),
                                editField: t("queue.edit"),
                                up: t("queue.up"),
                                down: t("queue.down"),
                                remove: t("queue.remove"),
                                save: t("queue.save"),
                                cancel: t("queue.cancel"),
                                files: item.files?.length
                                    ? t("queue.files", { count: item.files.length })
                                    : null
                            }}
                            first={index === 0}
                            last={index === queue.length - 1}
                            onSave={(text) => {
                                const next = queue.map((entry) =>
                                    entry.id === item.id ? { ...entry, text: text.trim() } : entry
                                );
                                saveQueue(
                                    next.filter((entry) => entry.text || entry.files?.length)
                                );
                            }}
                            onSendNow={() => void sendQueuedNow(item)}
                            onUp={() => saveQueue(moveItem(queue, index, index - 1))}
                            onDown={() => saveQueue(moveItem(queue, index, index + 1))}
                            onRemove={() =>
                                saveQueue(queue.filter((entry) => entry.id !== item.id))
                            }
                        />
                    ))}
                </QueueSection>
            </Queue>
        ) : null;

    const composer = (
        <div className="relative">
            {menu.list}
            {/* Voice mode takes the composer's place, as in ChatGPT; the
                composer stays mounted, so a draft is still there after. */}
            {!inCall ? (
                <polarSubagents.SubagentBar
                    list={subagentState.list}
                    budget={agentBudget}
                    onOpen={setOpenSubagent}
                    onStopAll={stopAllSubagents}
                />
            ) : null}
            <polarSubagents.SubagentDialog
                id={openSubagent}
                onClose={() => setOpenSubagent(null)}
                onContinue={(text) => void sendSpoken(text)}
                onChanged={() => void subagentState.reload()}
            />
            {busy && !inCall ? <BusyTip surface="chat" className="mb-1 px-1" /> : null}
            {side.open && side.current && !inCall ? (
                <polarBtw.PolarSideQuestion
                    earlier={side.earlier}
                    current={side.current}
                    onDismiss={side.dismiss}
                    onClearEarlier={side.clearEarlier}
                    onCopied={(ok) =>
                        toast.show({ title: t(ok ? "control.copied" : "control.copyFailed") })
                    }
                />
            ) : null}
            {goalState.goal && !inCall ? (
                <polarGoal.PolarGoalBar
                    goal={goalState.goal}
                    busy={busy || compacting || !!waitingApproval}
                    onContinue={() => {
                        const current = goalState.goal;
                        if (current) sendGoalTurn("resume", goals.continuationText(current));
                    }}
                    onClear={() => void clearGoal()}
                    onChange={(change) =>
                        void goalState.change(change).then((next) => {
                            // Resumed, it goes on from where it was held.
                            if (next && change.action === "resume")
                                sendGoalTurn("resume", goals.continuationText(next));
                        })
                    }
                />
            ) : null}
            {inCall ? (
                <PolarCall
                    host={callHost}
                    live={!!voice.realtime}
                    transcribed={transcribedCall}
                    onTranscribed={setTranscribedCall}
                    threadId={threadId}
                    temporary={temporary}
                    projectId={newProject}
                    provider={choice?.provider ?? null}
                    messages={chat.messages}
                    status={chat.status}
                    computer={barState.computer}
                    chatSees={chatReadsImages(providers, choice)}
                    onSend={(text, frame) => void sendSpoken(text, frame)}
                    onSaved={(said) => chat.setMessages((list) => [...list, ...said])}
                    onAttach={(file) => addFiles([file])}
                    speech={voice.speech}
                    payer={choice?.payer}
                    transcriber={voice.transcriber}
                    transcribers={voice.transcribers}
                    onTranscriber={chooseTranscriber}
                    tools={tools}
                    onStop={stopTurn}
                    onApprove={(id, approved) => {
                        setLastApproved(approved);
                        void chat.addToolApprovalResponse({ id, approved });
                    }}
                    onEnd={() => {
                        setInCall(false);
                        setTranscribedCall(false);
                        // Back to the box, which stayed in place for the call.
                        requestAnimationFrame(() => textarea.current?.focus());
                    }}
                />
            ) : null}
            {agent?.name ? (
                <div className="pb-2">
                    <AgentBar
                        agent={agent}
                        group={group}
                        onEnd={() => startNew()}
                    />
                </div>
            ) : null}
            {temporary && trialSkill ? (
                <div className="pb-2">
                    <SkillTrialBar
                        trial={trialSkill}
                        onEnd={() => {
                            setTrialSkill(null);
                            setTemporary(false);
                            startNew();
                        }}
                    />
                </div>
            ) : null}
            {waitingAsk ? (
                <div className="pb-2">
                    <PolarAskBar
                        key={waitingAsk.toolCallId}
                        questions={waitingAsk.questions}
                        busy={busy}
                        onAnswer={(output) => {
                            turnChoice.current = null;
                            void chat.addToolOutput({
                                tool: POLAR_ASK_TOOL as never,
                                toolCallId: waitingAsk.toolCallId,
                                output: output as never
                            });
                        }}
                    />
                </div>
            ) : null}
            <PickedChips
                picks={picks}
                onRemove={(index) => setPicks((list) => list.filter((_, at) => at !== index))}
            />
            <PolarComposer
                permissionMode
                kit={voiceKit}
                notice={voiceNotice}
                onNotice={setVoiceNotice}
                streaming={chat.status === "streaming"}
                inCall={inCall}
                highlighted={dragging}
                inputId={ids.input}
                label={t("composer.label")}
                value={input}
                onValueChange={(value) => {
                    if (value) setSuggested(null);
                    setInput(value);
                }}
                placeholder={ghost ?? t("composer.placeholder")}
                disabled={noKeys}
                textareaRef={textarea}
                marks={menu.marks}
                servers={conversationServers}
                onComputer={() => void pointAtComputer()}
                onMake={(kind) => {
                    startMake(threadId, kind);
                    textarea.current?.focus();
                }}
                textareaProps={{
                    ...menu.textareaProps,
                    "aria-describedby": ghost ? ids.suggestion : undefined,
                    onKeyDown: onComposerKey,
                    onPaste: (event) => {
                        const pasted = pastedFiles(event.clipboardData);
                        if (pasted.length > 0) {
                            event.preventDefault();
                            addFiles(pasted);
                        }
                    }
                }}
                onSubmit={() => submit()}
                sent={chat.messages.filter((message) => message.role === "user").map(textOf)}
                header={
                    <>
                        {menu.fields}
                        <MakeChip threadId={threadId} />
                        {codeTask ? (
                            <Chip
                                label={t("code.taskOn", {
                                    repo:
                                        codeTask.repo === null
                                            ? t("code.workspace")
                                            : codeTask.branch
                                              ? `${codeTask.repo}@${codeTask.branch}`
                                              : codeTask.repo
                                })}
                                removeLabel={t("code.taskClear")}
                                onRemove={() => setCodeTask(null)}
                            />
                        ) : null}
                        {state?.server ? (
                            <Chip
                                label={t(state.server.root ? "server.boundRoot" : "server.bound", {
                                    server: state.server.name
                                })}
                                removeLabel={t("server.unbind")}
                                onRemove={() => state.setServer(null)}
                            />
                        ) : null}
                        {quote ? (
                            <Chip
                                label={`${t("reply.to")} "${quote}"`}
                                removeLabel={t("reply.cancel")}
                                onRemove={() => setQuote(null)}
                            />
                        ) : null}
                        {editing ? (
                            <Chip
                                label={t("edit.editing")}
                                removeLabel={t("edit.cancel")}
                                onRemove={() => setEditing(null)}
                            />
                        ) : null}
                    </>
                }
                beforeInput={
                    ghost ? (
                        <>
                            <span id={ids.suggestion} className="sr-only">
                                {t("composer.suggestion.described", { text: ghost })}
                            </span>
                            {/* No Tab key on a touch screen: the suggestion is a tap. */}
                            <div className="hidden min-w-0 px-3 pt-2 [@media(pointer:coarse)]:flex">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="min-h-11 max-w-full"
                                    aria-label={t("composer.suggestion.use", { text: ghost })}
                                    onClick={() => acceptSuggestion(ghost)}
                                >
                                    <span className="truncate" title={ghost}>
                                        {ghost}
                                    </span>
                                </Button>
                            </div>
                        </>
                    ) : null
                }
                meter={
                    <ContextRing
                        used={contextNow}
                        draft={draftTokens}
                        window={windowOf(providers, choice)}
                        threadId={temporary ? null : threadId}
                        canCompact={canCompact}
                        onCompact={() => void compact(null, false)}
                        onMonth={() => setShowUsage(true)}
                    />
                }
                picker={
                    <>
                        <ModelSelector
                            providers={providers ?? []}
                            loading={providers === null}
                            problems={problems}
                            routes={routes}
                            choice={choice}
                            onChoice={pickModel}
                            open={modelOpen}
                            onOpenChange={(open) => {
                                setModelOpen(open);
                                if (!open) setTryFocus(null);
                            }}
                            focus={tryFocus}
                            onFocusClear={() => setTryFocus(null)}
                            effort={
                                choice && effort.kind !== "none"
                                    ? {
                                          levels:
                                              effort.kind === "ladder"
                                                  ? effort.levels
                                                  : TOGGLE_LEVELS,
                                          value: clampIntelligence(choice.intelligence, effort),
                                          onChange: (level) => pickEffort(level as Intelligence),
                                          labelOf: (level) =>
                                              effort.kind === "toggle"
                                                  ? t(
                                                        level === "fast"
                                                            ? "effort.thinkOff"
                                                            : "effort.think"
                                                    )
                                                  : t(`intelligence.${level as Intelligence}`),
                                          recommended:
                                              effort.kind === "ladder" &&
                                              effort.levels.includes("balanced")
                                                  ? "balanced"
                                                  : undefined
                                      }
                                    : null
                            }
                        />
                        {welcome && !temporary ? (
                            <polarCompare.AskSeveral
                                providers={providers ?? []}
                                choice={choice}
                                question={input}
                                hasFiles={files.length > 0}
                                onStart={(choices, options) => {
                                    rememberThread(threadKey, "");
                                    setComparison({
                                        question: input.trim(),
                                        blind: options.blind,
                                        columns: choices.map((one, at) => ({
                                            threadId: newId(),
                                            choice: one,
                                            sent: false,
                                            prompt: options.prompts[at] || undefined
                                        }))
                                    });
                                    setInput("");
                                }}
                            />
                        ) : null}
                    </>
                }
                attachId={ids.attach}
                attach={{
                    files,
                    error: fileError,
                    accept: POLAR_ATTACHMENT_TYPES,
                    disabled: noKeys || files.length >= POLAR_ATTACHMENT_MOST,
                    onFiles: addFiles,
                    onFailed: setFileError,
                    onRemove: removeFile,
                    onRetry: retryFile
                }}
                voiceMode={{
                    disabled: noKeys || !choice,
                    onOpen: () => {
                        answerActions.stopReading();
                        setTranscribedCall(false);
                        setInCall(true);
                    }
                }}
                submit={{
                    busy,
                    disabled: !choice || files.some(stillStaging),
                    sendLabel: t("actions.send"),
                    stopLabel: t("actions.stop"),
                    onStop: stopTurn,
                    stopping,
                    stoppingLabel: t("actions.stopping")
                }}
            />
        </div>
    );

    return (
        <div
            ref={setCallHost}
            className="relative flex h-full min-h-0 min-w-0 flex-1"
            {...dropHandlers}
        >
            {dragging ? (
                // The whole chat takes the drop, so it is the whole chat that says so.
                <div
                    aria-hidden
                    data-polar-drop-target
                    className="pointer-events-none absolute inset-1 z-30 rounded-lg border-2 border-dashed border-primary bg-primary/5"
                />
            ) : null}
            {sidebarShown ? (
                // The app rail's own width and surface: on this page it is the
                // only sidebar, so it reads as the one every other app has.
                <aside className="hidden w-56 shrink-0 flex-col border-e border-border bg-surface md:flex">
                    {threadList({
                        label: t("history.hide"),
                        icon: PanelLeftClose,
                        onClick: () => setSidebarHidden(true)
                    })}
                </aside>
            ) : null}
            {fullPage && !wide && !pane ? (
                <Dialog open={drawer} onOpenChange={setDrawer}>
                    <DialogContent
                        showClose={false}
                        aria-describedby={undefined}
                        onCloseAutoFocus={(event) => {
                            event.preventDefault();
                            const target = composerNext.current ? textarea : drawerButton;
                            composerNext.current = false;
                            if (target.current) target.current.focus();
                            else document.querySelector<HTMLElement>("[data-page-nav]")?.focus();
                        }}
                        className="left-0 top-0 flex h-full max-h-none w-72 max-w-[85vw] translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none rounded-r-xl border-y-0 border-l-0 bg-card p-0 data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-left-4"
                    >
                        <DialogTitle className="sr-only">{t("history.title")}</DialogTitle>
                        {threadList({
                            label: t("history.close"),
                            icon: X,
                            onClick: () => setDrawer(false)
                        })}
                    </DialogContent>
                </Dialog>
            ) : null}
            {!fullPage && showHistory ? (
                <div className="absolute inset-0 z-10 flex flex-col bg-card">
                    {threadList({
                        label: t("history.close"),
                        icon: X,
                        onClick: () => setShowHistory(false)
                    })}
                </div>
            ) : null}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                {pane && !started && !code.selected && !tabThread ? (
                    <div className="flex h-11 shrink-0 items-center justify-center">
                        <PolarModeSwitch code={code} />
                    </div>
                ) : null}
                {bar ? (
                    <PolarBarHead
                        state={barState}
                        avatar={<PolarAvatar state={avatarState} size={24} label={t(`mood.${mood}`)} />}
                        threadId={threadId}
                        busy={busy}
                        waiting={!!waitingApproval}
                        onStopAnswer={stopTurn}
                        onHandBack={(text) => void sendWithRoom({ text })}
                        onNew={() => startNew()}
                    />
                ) : null}
                {barState.compact ? null : (
                    <PolarHead pane={pane !== null} fullPage={fullPage}>
                        {fullPage && wide && collapsed ? (
                            <MessageAction
                                ref={drawerButton}
                                label={t("history.show")}
                                onClick={() => setSidebarHidden(false)}
                            >
                                <PanelLeftOpen />
                            </MessageAction>
                        ) : null}
                        {pane ? null : (
                            <>
                                <PolarAvatar state={avatarState} size={24} label={t(`mood.${mood}`)} />
                                <span className="polar-head-title min-w-0 truncate text-sm font-semibold text-foreground">
                                    {t("page.title")}
                                </span>
                            </>
                        )}
                        {pane ? null : <PolarModeSwitch code={code} />}
                        {pane ? null : <span className="flex-1" />}
                        {/* Commands, usage and settings belong to Polar, not to the
                            chat, so they stay in Code too; temporary and sharing are
                            the chat's own. */}
                        <>
                            {!threadShown ? null : !chatStarted ? (
                                <MessageAction
                                    label={temporary ? t("temporary.off") : t("temporary.on")}
                                    aria-pressed={temporary}
                                    className={cn(temporary && "bg-muted text-foreground")}
                                    onClick={() => setTemporary(!temporary)}
                                >
                                    <Ghost />
                                </MessageAction>
                            ) : temporary ? (
                                <MessageAction
                                    label={t("temporary.keep")}
                                    disabled={!chatAnswered}
                                    onClick={() => void keepTemporary()}
                                >
                                    <Bookmark />
                                </MessageAction>
                            ) : (
                                <MessageAction
                                    label={t("temporary.shareChat")}
                                    disabled={!chatAnswered}
                                    onClick={() => setSharingChat(true)}
                                >
                                    <Share2 />
                                </MessageAction>
                            )}
                            {pane ? null : <PlanUsagePopover sessionId={code.mode === "code" ? (code.selected ?? null) : null} />}
                            {pane && !threadShown ? null : pane ? (
                                <MessageAction
                                    label={t("commands.manage")}
                                    onClick={() => setManaging(true)}
                                >
                                    <SquareSlash />
                                </MessageAction>
                            ) : (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <MessageAction label={t("actions.more")}>
                                        <MoreHorizontal />
                                    </MessageAction>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="min-w-48">
                                    <DropdownMenuItem onSelect={() => setManaging(true)}>
                                        <SquareSlash />
                                        {t("commands.manage")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => setShowUsage(true)}>
                                        <Gauge />
                                        {t("usage.title")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onSelect={() =>
                                            settingsPath.openFromChat((href) => router.push(href))
                                        }
                                    >
                                        <Settings2 />
                                        {t("settings.open")}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                            )}
                        </>
                        {pane ? null : fullPage ? (
                            !wide || collapsed ? (
                                <MessageAction
                                    label={chatMode ? t("actions.new") : t("code.newTask")}
                                    onClick={startNewHere}
                                >
                                    <SquarePen />
                                </MessageAction>
                            ) : null
                        ) : (
                            <>
                                <MessageAction
                                    label={chatMode ? t("actions.new") : t("code.newTask")}
                                    onClick={startNewHere}
                                >
                                    <Plus />
                                </MessageAction>
                                <MessageAction
                                    label={t("history.title")}
                                    onClick={() => setShowHistory(true)}
                                >
                                    <History />
                                </MessageAction>
                                <Link
                                    href="/polar"
                                    aria-label={t("actions.openPage")}
                                    title={t("actions.openPage")}
                                    className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-card-hover hover:text-foreground"
                                >
                                    <Maximize2 className="h-3.5 w-3.5" />
                                </Link>
                                <MessageAction label={t("actions.close")} onClick={() => onClose?.()}>
                                    <X />
                                </MessageAction>
                            </>
                        )}
                    </PolarHead>
                )}

                {/* Chat stays mounted under Code, so a draft or an answer on its
                    way is still there when the switch goes back. */}
                {threadShown ? null : (
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                        <PolarCodeView
                            code={code}
                            fullPage={fullPage}
                            draft={sharedDraft}
                            avatar={<PolarAvatar state={avatarState} size={64} />}
                            voiceKit={voiceKit}
                            providers={providers}
                            onPolarTask={startCodeChat}
                            onHistory={() => setShowHistory(true)}
                            onToggleHistory={() => {
                                if (pane) pane.toggleSidebar();
                                else if (!fullPage) setShowHistory((shown) => !shown);
                                else if (wide) setSidebarHidden(!collapsed);
                                else setDrawer((open) => !open);
                            }}
                        />
                    </div>
                )}
                <div
                    className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !threadShown && "hidden")}
                    hidden={threadShown ? undefined : true}
                    inert={threadShown ? undefined : true}
                >
                    {tabRead === "reading" ? (
                        <div
                            className="mx-auto w-full max-w-3xl flex-1 space-y-4 overflow-hidden p-4"
                            aria-busy
                        >
                            {[45, 90, 75, 60].map((width, index) => (
                                <Skeleton
                                    key={width}
                                    className={cn("h-4", index === 0 && "ms-auto h-9 rounded-lg")}
                                    style={{ width: `${width}%` }}
                                />
                            ))}
                        </div>
                    ) : tabRead ? (
                        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                            <p role="alert" className="text-sm text-muted-foreground">
                                {t(tabRead === "gone" ? "bench.chatGone" : "bench.chatFailed")}
                            </p>
                            {tabRead === "failed" ? (
                                <Button size="sm" variant="outline" onClick={openTab}>
                                    {t("code.retry")}
                                </Button>
                            ) : null}
                        </div>
                    ) : comparison ? (
                        <polarCompare.PolarCompare
                            comparison={comparison}
                            onChange={setComparison}
                            providers={providers ?? []}
                            isAdmin={isAdmin}
                            settings={{ web, toolNames: Object.keys(tools) }}
                            onClose={() => setComparison(null)}
                            onContinue={(id) => {
                                setComparison(null);
                                void openThread(id);
                            }}
                            onSettled={(id, answered) => {
                                sidebar.refresh(true);
                                if (answered) askTitle(id);
                            }}
                        />
                    ) : barState.compact ? (
                        <div className="min-w-0 shrink-0 p-2">{composer}</div>
                    ) : welcome ? (
                        <PolarWelcome
                            avatar={<PolarAvatar state={avatarState} size={64} />}
                            title={
                                temporary
                                    ? t("temporary.title")
                                    : greetingNow
                                      ? t(
                                            `greetings.${greetingNow.key}` as "greetings.any.plain1",
                                            greetingNow.values
                                        )
                                      : t("welcome")
                            }
                            description={temporary ? t("temporary.body") : undefined}
                        >
                            {queueView}
                            {composer}
                            {suggestions}
                        </PolarWelcome>
                    ) : (
                        <PolarThreadFrame
                            fullPage={fullPage}
                            dock={
                                <>
                                    {queueView}
                                    <ContextBar
                                        used={contextNow}
                                        draft={draftTokens}
                                        window={windowOf(providers, choice)}
                                        canCompact={canCompact}
                                        onCompact={() => void compact(null, false)}
                                    />
                                    {bar ? null : (
                                        <ComputerCard
                                            parts={barState.parts}
                                            threadId={threadId}
                                            busy={busy}
                                            waiting={!!waitingApproval}
                                            onStopAnswer={stopTurn}
                                            onHandBack={(text) => void sendWithRoom({ text })}
                                        />
                                    )}
                                    {composer}
                                </>
                            }
                        >
                            {temporary ? (
                                <p className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
                                    <Ghost className="size-3.5 shrink-0" />
                                    <span className="min-w-0">{t("temporary.banner")}</span>
                                </p>
                            ) : null}
                            {noKeys ? (
                                <div className="rounded-lg border border-border bg-background p-3 text-sm text-muted-foreground">
                                    <p className="text-foreground">{t("noKeys.title")}</p>
                                    <p className="mt-1">
                                        {t(spendsDeployment ? "noKeys.body" : "noKeys.ownOnly")}
                                    </p>
                                    <div className="mt-2 flex flex-wrap gap-3">
                                        <Link
                                            href="/polar/settings/providers"
                                            className="text-primary hover:underline"
                                        >
                                            {t("noKeys.own")}
                                        </Link>
                                        {isAdmin ? (
                                            <Link
                                                href="/admin/apps/polar/settings/providers"
                                                className="text-primary hover:underline"
                                            >
                                                {t("noKeys.admin")}
                                            </Link>
                                        ) : null}
                                    </div>
                                </div>
                            ) : chat.messages.length === 0 ? (
                                <ConversationEmptyState
                                    icon={<PolarAvatar state={avatarState} size={64} />}
                                    description={t("empty")}
                                >
                                    {suggestions}
                                </ConversationEmptyState>
                            ) : null}
                            <PreviewPickContext.Provider value={pick}>
                                {chat.messages.map((message, index) => {
                                    const marker = compactionOf(message);
                                    if (marker) {
                                        return (
                                            <CompactionDivider
                                                key={message.id}
                                                summary={summaryOf(message)}
                                                auto={marker.auto}
                                            />
                                        );
                                    }
                                    const versions = versionsOf(tree.current, message.id);
                                    const at = versions.indexOf(message.id);
                                    return (
                                        <MessageView
                                            key={message.id}
                                            message={message}
                                            tools={tools}
                                            last={index === chat.messages.length - 1}
                                            busy={busy}
                                            explained={
                                                message.id === stopped ||
                                                (index === chat.messages.length - 1 && !!looseError)
                                            }
                                            version={{
                                                current: at + 1,
                                                total: versions.length
                                            }}
                                            onVersion={(step) => {
                                                const target = versions[at + step];
                                                if (target) switchVersion(index, target);
                                            }}
                                            onApprove={(id, approved, reason) => {
                                                setLastApproved(approved);
                                                void chat.addToolApprovalResponse({
                                                    id,
                                                    approved,
                                                    ...(reason ? { reason } : {})
                                                });
                                            }}
                                            onEdit={() => {
                                                setEditing(message.id);
                                                setInput(textOf(message));
                                                setMentions(mentionsOf(message));
                                                textarea.current?.focus();
                                            }}
                                            onResend={() => {
                                                // Everything after it goes, as an edit
                                                // does; the answer it had stays in the
                                                // tree as the earlier version.
                                                const at = chat.messages.findIndex(
                                                    (entry) => entry.id === message.id
                                                );
                                                if (at < 0 || busy || waitingApproval) return;
                                                setLastApproved(false);
                                                turnChoice.current = null;
                                                chat.setMessages(chat.messages.slice(0, at));
                                                void chat.sendMessage({
                                                    parts: message.parts,
                                                    metadata: message.metadata
                                                });
                                            }}
                                            onQuote={() => setQuote(textOf(message).slice(0, 200))}
                                            onSaveCommand={() =>
                                                setCommandDraft({
                                                    prompt: textOf(message).slice(
                                                        0,
                                                        polarShared.POLAR_COMMAND_PROMPT_MAX
                                                    )
                                                })
                                            }
                                            onRegenerate={regenerateWith}
                                            onAsk={(text) => void sendSpoken(text)}
                                            formReplies={formReplies}
                                            onSubmitForm={(callId, input, values) => {
                                                const form = formOf(input);
                                                if (!form || busy) return;
                                                turnChoice.current = null;
                                                setLastApproved(false);
                                                void sendWithRoom({
                                                    text: formReplyText(form, values),
                                                    metadata: { form: { callId, values } }
                                                });
                                            }}
                                            subagents={subagentState.list}
                                            onOpenSubagent={setOpenSubagent}
                                            providers={providers ?? []}
                                            mark={marks[message.id] ?? null}
                                            onMark={(change) => markAnswer(message.id, change)}
                                            speech={voice.speech}
                                            payer={choice?.payer ?? null}
                                            onShare={
                                                temporary
                                                    ? undefined
                                                    : () => setSharingFrom(message.id)
                                            }
                                            renderFailure={(failure) => (
                                                <PolarFailureNotice
                                                    failure={failure}
                                                    isAdmin={isAdmin}
                                                    providers={providers ?? []}
                                                    failedModel={failedOn(
                                                        index === chat.messages.length - 1
                                                    )}
                                                    // Only the newest answer offers to
                                                    // try again; older ones say what
                                                    // happened.
                                                    onRetry={
                                                        index === chat.messages.length - 1
                                                            ? retryTurn
                                                            : undefined
                                                    }
                                                    onTryWith={
                                                        index === chat.messages.length - 1
                                                            ? tryWith
                                                            : undefined
                                                    }
                                                />
                                            )}
                                            onRewind={() => void rewindTo(message)}
                                            onBranch={
                                                temporary
                                                    ? undefined
                                                    : () => void branchFrom(message.id)
                                            }
                                        />
                                    );
                                })}
                            </PreviewPickContext.Provider>
                            {compacting ? (
                                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                    <ThinkingOrb state="breathing" size={20} decorative />
                                    <Shimmer>{t("compact.working")}</Shimmer>
                                </div>
                            ) : null}
                            {chat.status === "submitted" ||
                            (chat.status === "streaming" &&
                                chat.messages.at(-1)?.role === "assistant" &&
                                showsNothingYet(chat.messages.at(-1)!.parts as never)) ? (
                                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                    <ThinkingOrb state="breathing" size={20} decorative />
                                    <Shimmer>
                                        <BusyVerb />
                                    </Shimmer>
                                </div>
                            ) : null}
                            {looseError ? (
                                <PolarFailureNotice
                                    failure={polarFailure.decodeLooseFailure(looseError.message)}
                                    isAdmin={isAdmin}
                                    providers={providers ?? []}
                                    failedModel={failedOn(true)}
                                    onRetry={retryTurn}
                                    onTryWith={tryWith}
                                />
                            ) : null}
                        </PolarThreadFrame>
                    )}
                </div>
            </div>
            {showUsage ? <UsageDialog onClose={() => setShowUsage(false)} /> : null}
            {showContext ? (
                <ContextDialog
                    used={contextNow}
                    window={windowOf(providers, choice)}
                    threadId={temporary ? null : threadId}
                    canCompact={canCompact}
                    onCompact={() => {
                        setShowContext(false);
                        void compact(null, false);
                    }}
                    onMonth={() => {
                        setShowContext(false);
                        setShowUsage(true);
                    }}
                    onClose={() => setShowContext(false)}
                />
            ) : null}
            {managing ? (
                <polarCommands.CommandsDialog
                    store={commands}
                    providers={providers ?? []}
                    onClose={() => setManaging(false)}
                    onEdit={setCommandDraft}
                />
            ) : null}
            {sharingChat ? (
                <PolarShareDialog row={{ id: threadId }} onClose={() => setSharingChat(false)} />
            ) : null}
            {sharingFrom ? (
                <PolarShareDialog
                    row={{ id: threadId }}
                    upTo={sharingFrom}
                    onClose={() => setSharingFrom(null)}
                />
            ) : null}
            {rewindDialog}
            {commandDraft ? (
                <polarCommands.CommandForm
                    draft={commandDraft}
                    commands={commands.commands}
                    providers={providers ?? []}
                    onClose={() => setCommandDraft(null)}
                    onSaved={commands.saved}
                />
            ) : null}
        </div>
    );
}

/** The row over the conversation; in a tab, its buttons on the tab strip. */
function PolarHead({
    pane,
    fullPage,
    children
}: {
    pane: boolean;
    fullPage: boolean;
    children: ReactNode;
}) {
    if (pane) return <PaneActions>{children}</PaneActions>;
    return (
        <div
            className={cn(
                "polar-head flex h-11 shrink-0 items-center gap-2 px-3",
                !fullPage && "border-b border-border"
            )}
        >
            {children}
        </div>
    );
}

/** The window of the chosen model: the provider's own figure when its API
 *  reports one, else the catalog's; null for Automatic (the model is picked
 *  per turn) or a model with no known window. */
export function windowOf(
    providers: ModelSelectorProvider[] | null,
    choice: ModelChoice | null
): number | null {
    if (!choice || isAutomatic(choice)) return null;
    const model = providers
        ?.find((entry) => entry.provider === choice.provider)
        ?.models.find((entry) => entry.model === choice.model) as
        { contextTokens?: unknown; providerContextTokens?: unknown } | undefined;
    return contextWindowOf({
        provider:
            typeof model?.providerContextTokens === "number" ? model.providerContextTokens : null,
        catalogue: typeof model?.contextTokens === "number" ? model.contextTokens : null
    });
}

/** Whether the picker offers this model to the person now. */

function offered(providers: ModelSelectorProvider[] | null, choice: ModelChoice): boolean {
    return (providers ?? []).some((entry) =>
        entry.models.some(
            (model) => model.provider === choice.provider && model.model === choice.model
        )
    );
}

function moveItem<T>(list: T[], from: number, to: number): T[] {
    const next = [...list];
    const [moved] = next.splice(from, 1);
    if (moved !== undefined) next.splice(to, 0, moved);
    return next;
}

function Chip({
    label,
    removeLabel,
    onRemove
}: {
    label: string;
    removeLabel: string;
    onRemove: () => void;
}) {
    return (
        <span
            className="inline-flex min-w-0 max-w-full items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
            title={label}
        >
            <span className="min-w-0 truncate">{label}</span>
            <button
                type="button"
                aria-label={removeLabel}
                title={removeLabel}
                onClick={onRemove}
                className="relative [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-3.5 shrink-0"
            >
                <X className="h-3 w-3" />
            </button>
        </span>
    );
}

type ToolPart = {
    type: string;
    state: ToolState;
    toolCallId: string;
    toolName?: string;
    input?: unknown;
    output?: unknown;
    errorText?: string;
    approval?: ConfirmationApproval;
};

function MessageView({
    message,
    tools,
    last,
    busy,
    explained,
    version,
    onVersion,
    onApprove,
    onEdit,
    onResend,
    onQuote,
    onSaveCommand,
    onRegenerate,
    onAsk,
    formReplies,
    onSubmitForm,
    subagents,
    onOpenSubagent,
    providers,
    mark,
    onMark,
    speech,
    payer,
    onShare,
    onBranch,
    onRewind,
    renderFailure
}: {
    message: UIMessage;
    tools: Record<string, ToolDescription>;
    last: boolean;
    busy: boolean;
    /** Whether something else already says why this answer is empty: a stop, a dropped turn. */
    explained: boolean;
    version: { current: number; total: number };
    onVersion: (step: -1 | 1) => void;
    onApprove: (id: string, approved: boolean, reason?: string) => void;
    onEdit: () => void;
    /** Sends one of the person's own messages again, as it was. */
    onResend?: () => void;
    onQuote: () => void;
    onSaveCommand: () => void;
    onRegenerate: (options: answerActions.RegenerateOptions) => void;
    /** Sends a line as the next question, for a step offered under an answer. */
    onAsk?: (text: string) => void;
    formReplies?: ReadonlyMap<string, FormValues>;
    onSubmitForm?: (callId: string, input: unknown, values: FormValues) => void;
    /** The chat's subagents as last read, for a background card. */
    subagents?: readonly subagentShared.SubagentView[] | null;
    onOpenSubagent?: (id: string) => void;
    providers: ModelSelectorProvider[];
    mark: PolarMark | null;
    onMark: (change: answerActions.MarkChange) => Promise<boolean>;
    /** Whether this person has a voice to read answers aloud with. */
    speech: boolean;
    payer: string | null;
    onShare?: () => void;
    onBranch?: () => void;
    /** Rewinds the conversation to this message, for the reader's own. */
    onRewind?: () => void;
    /** Why this answer has nothing else to show, drawn the way the panel words it. */
    renderFailure: (failure: polarFailure.StoredFailure) => ReactNode;
}) {
    const t = useTranslations("polar");
    // The server the chat is bound to, for a command card to name it.
    const polarState = useContext(PolarContext);
    const trustAllowed = useTrustAllowed();
    const mine = message.role === "user";
    const from = mine ? "user" : "assistant";
    const meta = (message.metadata ?? {}) as {
        fellBackFrom?: string | null;
        speaker?: unknown;
        fellBackWhy?: "not_allowed";
        /** The model Automatic picked that was refused, when another answered. */
        standInFor?: string;
        /** Why the answer came whole instead of streaming (`bedrock-stream.ts`). */
        streamless?: "permission" | "no-streaming";
        /** The providers the turn was routed past, and why (`passedOverProviders`). */
        passedOver?: ReadonlyArray<{ provider?: unknown; kind?: unknown }>;
        /** Steps refused before the answer, and the model that gave it. */
        fallbackAttempts?: number;
        routedVia?: string;
        workedMs?: number;
        model?: string;
        automatic?: boolean;
        usage?: unknown;
    };
    const spent = answerSpendOf(meta.usage);
    const passedOver = polarFailure.passedOverOf(meta.passedOver);
    const files = message.parts.filter((part) => part.type === "file");
    const streaming = busy && last;
    const toolName = (name: string) =>
        tools[name]?.title ??
        (name === "polar_remember"
            ? t("memory.remember")
            : name === "polar_forget"
              ? t("memory.forget")
              : name === "polar_recall"
                ? t("memoryNotes.tools.recall")
                : name === "polar_update_memory"
                  ? t("memoryNotes.tools.update")
                  : name === "agent_note_save"
                    ? t("alwaysOn.steps.noted")
                  : name === "agent_note_delete"
                    ? t("alwaysOn.steps.forgot")
                  : name === "polar_show" || name === "polar_draw" || name === "polar_card"
                    ? t("visual.tool")
                    : name === "polar_weather"
                      ? t("visual.weather.tool")
                      : // A tool with no title of its own is said in words, never by its id.
                        codeSteps.humanToolName(name).label);
    // A step says what it is doing while it runs and what it did once done,
    // with what it searched for or which site it read (`step-words.ts`).
    const stepTitle = (name: string, input: unknown, state?: string) => {
        const done = state === "output-available" || state === "output-error";
        const run = serverCommand.serverCommandOf(name, input);
        if (run)
            return t(done ? "server.stepDone" : "server.stepRunning", {
                command: run.command.split("\n")[0]!.slice(0, 80)
            });
        const repo = repoStepOf(name, input);
        if (repo) {
            const group = done ? "repoDone" : "repo";
            return repo.kind === "search"
                ? t(`${group}.search`, { repo: repo.repo, query: repo.detail })
                : t(`${group}.${repo.kind}`, { repo: repo.repo, path: repo.detail });
        }
        // Which note the agent's memory changed, said on the line itself.
        if (name === "agent_note_save" || name === "agent_note_delete") {
            const note = (input as { name?: unknown } | null)?.name;
            const key = name === "agent_note_save" ? "noted" : "forgot";
            return typeof note === "string"
                ? t(`alwaysOn.steps.${key}Named`, { name: note.slice(0, 80) })
                : t(`alwaysOn.steps.${key}`);
        }
        if (name === SIGN_IN_TOOL) return t(done ? "web.signedInStep" : "web.signingInStep");
        const computer = computerStepOf(name, input);
        if (computer) {
            const target = computer.target || t("computer.thisComputer");
            return t(`computer.steps.${computer.kind}.${done ? "done" : "running"}`, { target });
        }
        const browser = browserStepOf(name, input);
        if (browser) {
            // The element it acted on, else the site it was on (`step-words.ts`).
            const target = browser.element || browser.site || t("web.thisPage");
            return t(`web.browserSteps.${browser.kind}.${done ? "done" : "running"}`, { target });
        }
        const step = webStepOf(name, input);
        if (!step) return toolName(name);
        if (step.kind === "read")
            return t(done ? "web.read" : "web.reading", { site: step.detail });
        if (!step.detail) return t(done ? "web.searched" : "code.verb.webSearch.running");
        return t(done ? "web.searchedFor" : "web.searchingFor", { query: step.detail });
    };
    const sources = mine ? [] : sourcesOf(message.parts as never);
    // A repository read refused over the GitHub App carries the step that fixes
    // it; the answer relays the reason and this draws the button.
    const gaps = mine
        ? []
        : gapsOf(
              message.parts.flatMap((part) => {
                  const tool = part as unknown as ToolPart;
                  const name =
                      part.type === "dynamic-tool" ? (tool.toolName ?? "") : part.type.slice(5);
                  return part.type.startsWith("tool-") || part.type === "dynamic-tool"
                      ? repoStepOf(name, tool.input) && tool.state === "output-available"
                          ? [tool.output]
                          : []
                      : [];
              })
          );
    const unanswered =
        !mine &&
        !streaming &&
        !explained &&
        !gaps.length &&
        answeredNothing(message.parts as never);
    const { copied, copy } = useCopied();
    const toast = useToast();
    const reading = answerActions.useReading(message.id);
    const compact = useCompactActions();
    const tap = useTapToReveal(compact);
    const toolOf = (part: UIMessage["parts"][number]) => {
        if (!part.type.startsWith("tool-") && part.type !== "dynamic-tool") return null;
        const tool = part as unknown as ToolPart;
        const name = part.type === "dynamic-tool" ? (tool.toolName ?? "tool") : part.type.slice(5);
        // Finding which tool to load is Polar's housekeeping, not a step.
        if (codeSteps.isHiddenStep({ name })) return null;
        return { tool, name };
    };
    // Thinking and tool calls fold into one line above the answer. A call
    // waiting for (or given) an approval and a call that failed stay in view.
    // A view Polar drew is part of the answer, not of the work; one the model
    // got wrong is a failed step like any other and folds with them.
    const drawn = (part: UIMessage["parts"][number]) =>
        (isVisualPart(part) || isUiPart(part)) &&
        (part as unknown as ToolPart).state !== "output-error";
    // A result the chat draws as it is (`tool-results.ts`): the forecast, or a
    // list of records. Drawn under its folded step; the model only adds a line.
    const weatherDrawn = drewWeather(message.parts as never);
    const lists = drawnLists(message.parts as never);
    const resultView = (part: UIMessage["parts"][number], index: number) => {
        const tool = part as unknown as ToolPart;
        if (tool.state !== "output-available") return null;
        const page = appCallOf(tool.output);
        if (page)
            return (
                <ConnectorApp
                    key={`page-${tool.toolCallId}`}
                    call={page}
                    callId={tool.toolCallId}
                    input={tool.input}
                    onAsk={busy ? undefined : onAsk}
                />
            );
        if (isWeatherResult(part)) {
            const visual = weatherDrawn ? null : weatherVisualOf(tool.output);
            return visual ? <PolarVisualView key={index} visual={visual} onAsk={onAsk} /> : null;
        }
        const list = lists.get(part as never);
        return list ? <UiTreeView key={index} input={list} /> : null;
    };
    // A subagent is a card of its own, never one of the folded steps.
    const isTask = (part: UIMessage["parts"][number]) =>
        part.type === `tool-${subagentShared.TASK_TOOL}`;
    const folded = (part: UIMessage["parts"][number]) => {
        // Thinking that came with no words counts only while it lasts.
        if (part.type === "reasoning") return streaming || part.text.trim() !== "";
        if (isTask(part) || isAskPart(part) || isFormPart(part)) return false;
        // The proposed agent is a card, never a folded step.
        if (part.type === `tool-${POLAR_OFFER_AGENT_TOOL}`) return false;
        if (isMediaPart(part)) return false;
        if (isVisualPart(part) || isUiPart(part)) return !drawn(part);
        const found = toolOf(part);
        return !!found && !found.tool.approval && found.tool.state !== "output-error";
    };
    const work = message.parts.filter(folded);
    const toolParts = message.parts.flatMap((part) => {
        const found = drawn(part) || isMediaPart(part) ? null : toolOf(part);
        return found ? [found] : [];
    });
    const failed = toolParts.filter(({ tool }) => tool.state === "output-error").length;
    const lastWork = message.parts
        .filter((part) => folded(part) || toolOf(part)?.tool.state === "output-error")
        .at(-1);
    const lastTool = lastWork ? toolOf(lastWork) : null;
    const answering = message.parts
        .slice(lastWork ? message.parts.indexOf(lastWork) + 1 : 0)
        .some((part) => part.type === "text" && withoutPseudoToolCalls(part.text).trim() !== "");
    // The model is thinking right now: its words are drawn as they arrive, and
    // fold away once the answer starts.
    const thinkingLive = streaming && !answering && lastWork?.type === "reasoning";
    const worked = joinThoughts(work, (part) => (part.type === "reasoning" ? part.text : null));
    const thinking = thinkingLive ? worked.at(-1) : undefined;
    const current =
        lastTool &&
        (lastTool.tool.state === "input-streaming" || lastTool.tool.state === "input-available")
            ? stepTitle(lastTool.name, lastTool.tool.input, lastTool.tool.state)
            : thinking?.text && thinking.parts.includes(lastWork!)
              ? thoughtLine(thinking.text)
              : null;
    const workIndex = message.parts.findIndex(folded);
    // Two or more page reads waiting at once: one question for all of them.
    const siteBatch = mine ? null : siteBatchOf(message.parts as never);
    // A call as one step of the shared action display, in the chat's own
    // words for it, timed from when this tab first saw it run.
    const actionOfPart = (
        part: UIMessage["parts"][number],
        index: number
    ): actionDisplay.ActionStep | null => {
        const found = toolOf(part);
        if (!found) return null;
        const { tool, name } = found;
        const id = `${message.id}:${tool.toolCallId || index}`;
        const state = actionDisplay.actionStateOfTool(tool.state);
        const kind = chatStepKind(name, tool.input);
        const times = seenTimes(id, actionDisplay.isLive({ state }));
        return actionDisplay.actionOf({
            id,
            name,
            input: tool.input,
            output: tool.output,
            error: tool.errorText ?? null,
            state,
            // A described command is said by its description, beside the command.
            title: serverCommand.serverCommandOf(name, tool.input)?.description
                ? null
                : stepTitle(name, tool.input, tool.state),
            verb: kind.verb,
            fields: kind.fields,
            startedAt: times.startedAt,
            ms: times.ms
        });
    };
    const renderTool = (part: UIMessage["parts"][number], index: number, opened = false) => {
        const step = actionOfPart(part, index);
        if (!step) return null;
        return (
            <ActionGroupView
                key={index}
                group={{ id: step.id, family: step.family, steps: [step] }}
                defaultOpen={opened}
            />
        );
    };
    // Subagents started side by side read as one line, "Running 2 subagents",
    // that opens to their cards.
    const taskCard = (part: UIMessage["parts"][number], index: number) => {
        const tool = part as unknown as ToolPart;
        const output =
            tool.state === "output-error"
                ? subagentShared.erroredTask()
                : subagentShared.readTaskOutput(tool.output);
        return (
            <polarSubagents.SubagentCard
                key={index}
                output={output}
                streaming={streaming}
                live={
                    output?.id ? (subagents?.find((entry) => entry.id === output.id) ?? null) : null
                }
                onOpen={(id) => onOpenSubagent?.(id)}
            />
        );
    };
    const taskRuns = new Map<number, number[]>();
    const inTaskRun = new Set<number>();
    {
        let run: number[] = [];
        const close = () => {
            if (run.length > 1) {
                taskRuns.set(run[0]!, run);
                for (const at of run) inTaskRun.add(at);
            }
            run = [];
        };
        message.parts.forEach((part, index) => {
            if (isTask(part)) run.push(index);
            else if (part.type !== "step-start") close();
        });
        close();
    }
    // A turn the goal sent itself reads as a line, not as something typed.
    const goalTurn = goals.goalTurnOf(message);
    if (goalTurn === "continue" || goalTurn === "resume") {
        return <polarGoal.PolarGoalStep resumed={goalTurn === "resume"} />;
    }
    const spoken = mine ? "" : wordsOf(message);
    // An error says what happened on its own line; no model "answered" it.
    const failedOnly =
        !spoken && message.parts.some((part) => polarFailure.failureOf(part) !== null);
    const answeredLine =
        !mine && typeof meta.model === "string" && !failedOnly ? (
            <>
                {t(meta.automatic ? "picker.autoPicked" : "picker.answeredBy", {
                    model: meta.model
                })}
                {spent ? <AnswerSpendLine spent={spent} /> : null}
            </>
        ) : null;
    const entries: ToolbarEntry[] = [
        ...(mine
            ? [
                  {
                      key: "edit",
                      label: t("actions.edit"),
                      icon: <Pencil />,
                      onSelect: onEdit,
                      main: true
                  },
                  ...(!busy && onResend
                      ? [
                            {
                                key: "resend",
                                label: t("actions.resend"),
                                icon: <RotateCw />,
                                onSelect: onResend
                            }
                        ]
                      : []),
                  ...(!busy && onRewind
                      ? [
                            {
                                key: "rewind",
                                label: t("rewind.action"),
                                icon: <Undo2 />,
                                onSelect: onRewind
                            }
                        ]
                      : []),
                  {
                      key: "save",
                      label: t("commands.saveAs"),
                      icon: <BookmarkPlus />,
                      onSelect: onSaveCommand
                  }
              ]
            : []),
        { key: "reply", label: t("actions.reply"), icon: <Reply />, onSelect: onQuote },
        {
            key: "copy",
            label: copied ? t("actions.copied") : t("actions.copy"),
            icon: <CopyIcon copied={copied} />,
            onSelect: () => void copy(textOf(message)),
            main: true
        },
        ...(!busy && onBranch
            ? [
                  {
                      key: "branch",
                      label: t("actions.branch"),
                      icon: <GitBranchPlus />,
                      onSelect: onBranch
                  }
              ]
            : []),
        ...(!mine ? [{ key: "rate" as const, mark, onMark }] : []),
        ...(spoken ? [{ key: "publish" as const, source: spoken }] : []),
        ...(speech && spoken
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
                              : answerActions.readAloud(message.id, spoken, payer, (error) =>
                                    toast.show({ title: t(`voice.errors.${error}`) })
                                )
                  }
              ]
            : []),
        ...(!mine && onShare
            ? [{ key: "share", label: t("actions.share"), icon: <Share2 />, onSelect: onShare }]
            : [])
    ];
    return (
        <Message from={from} onClick={tap.onClick}>
            {/* Who spoke, in a chat with more than one agent. */}
            {!mine && typeof meta.speaker === "string" ? (
                <p className="text-xs font-medium text-foreground">{meta.speaker}</p>
            ) : null}
            {meta.fellBackFrom ? (
                <p className="text-xs text-warning-ink">
                    {meta.fellBackWhy ? t("company.modelNotAllowed") : t("errors.modelGone")}
                </p>
            ) : null}
            {meta.streamless ? (
                <p className="text-xs text-muted-foreground">
                    {t(`errors.streamless.${meta.streamless}`)}
                </p>
            ) : null}
            {meta.standInFor && meta.model ? (
                <p className="text-xs text-muted-foreground">
                    {t("errors.stoodIn", { busy: meta.standInFor, model: meta.model })}
                    {passedOver.length > 0
                        ? ` ${t("errors.passedOver", {
                              list: passedOver
                                  .map((entry) =>
                                      t("errors.passedOverEntry", {
                                          provider: entry.provider,
                                          reason: t(`errors.provider.reasons.${entry.kind}`)
                                      })
                                  )
                                  .join(", ")
                          })}`
                        : null}
                </p>
            ) : null}
            {!(meta.standInFor && meta.model) &&
            typeof meta.fallbackAttempts === "number" &&
            meta.fallbackAttempts > 0 &&
            meta.routedVia ? (
                <p className="text-xs text-muted-foreground">
                    {t("gatewayRouting.answer.after", {
                        model: meta.routedVia,
                        count: meta.fallbackAttempts
                    })}
                </p>
            ) : null}
            <AttachmentList
                className={mine ? "justify-end" : undefined}
                files={files.map((part, index) => ({
                    id: String(index),
                    url: part.url,
                    filename: part.filename,
                    mediaType: part.mediaType,
                    size: sizeOf(part.providerMetadata)
                }))}
            />
            {mine ? <EditAttached files={files} /> : null}
            {message.parts.map((part, index) => {
                if (siteBatch?.indexes.includes(index)) {
                    if (index !== siteBatch.first) return null;
                    const answerAll = (approved: boolean, reason?: string) => {
                        for (const id of siteBatch.approvals) onApprove(id, approved, reason);
                    };
                    return (
                        <SiteBatchConfirmation
                            key={`batch-${index}`}
                            sites={siteBatch.sites}
                            onAll={() => answerAll(true)}
                            onAlways={
                                trustAllowed ? () => answerAll(true, ALWAYS_SITE_REASON) : undefined
                            }
                            onDeny={() => answerAll(false)}
                        />
                    );
                }
                if (index === workIndex) {
                    return (
                        <Fragment key={`work-${index}`}>
                            <Work
                                messageId={message.id}
                                streaming={streaming && !answering}
                                follow={thinkingLive ? { open: false } : undefined}
                                current={current}
                                orb={
                                    streaming && !answering
                                        ? (orbForActivity({
                                              status: "streaming",
                                              parts: message.parts
                                          }) ?? undefined)
                                        : undefined
                                }
                                tools={toolParts.length}
                                failed={failed}
                                summary={
                                    toolParts.length === 0 && typeof meta.workedMs !== "number"
                                        ? (thoughtLine(worked.at(-1)?.text ?? "") ?? undefined)
                                        : undefined
                                }
                                seconds={
                                    typeof meta.workedMs === "number"
                                        ? Math.max(1, Math.round(meta.workedMs / 1000))
                                        : null
                                }
                            >
                                {codeSteps
                                    .groupRuns(worked, ({ part: entry }) => {
                                        const found = toolOf(entry);
                                        return found && found.tool.state === "output-available"
                                            ? chatStepGroup(
                                                  found.name,
                                                  found.tool.input,
                                                  found.tool.output
                                              )
                                            : null;
                                    })
                                    .map((run) => {
                                        if (run.kind === "group") {
                                            const members = run.entries.flatMap(({ part: entry }) => {
                                                const step = actionOfPart(
                                                    entry,
                                                    message.parts.indexOf(entry)
                                                );
                                                return step ? [step] : [];
                                            });
                                            if (members.length === 0) return null;
                                            return (
                                                <ActionGroupView
                                                    key={message.parts.indexOf(run.entries[0]!.part)}
                                                    group={{
                                                        id: members[0]!.id,
                                                        family: members[0]!.family,
                                                        steps: members
                                                    }}
                                                    defaultOpen={false}
                                                />
                                            );
                                        }
                                        const { part: entry, text, parts } = run.entry;
                                        return text !== null ? (
                                            <Reasoning
                                                key={message.parts.indexOf(entry)}
                                                isStreaming={thinkingLive && parts.includes(lastWork!)}
                                                text={text}
                                                alone={worked.length === 1}
                                            />
                                        ) : (
                                            renderTool(entry, message.parts.indexOf(entry))
                                        );
                                    })}
                            </Work>
                            {/* What this first step drew, as for any later one. */}
                            {resultView(part, index)}
                        </Fragment>
                    );
                }
                if (part.type === goals.GOAL_PART) {
                    const judged = goals.readGoal("data" in part ? part.data : null);
                    return judged ? <polarGoal.PolarGoalVerdict key={index} goal={judged} /> : null;
                }
                if (folded(part)) return resultView(part, index);
                const failure = polarFailure.failureOf(part);
                // A stored answer that broke after it had answered keeps its
                // answer, with no card saying it could not.
                if (failure) {
                    return showsFailure(failure, message.parts as never) ? (
                        <div key={index}>{renderFailure(failure)}</div>
                    ) : null;
                }
                if (part.type === "text") {
                    // A tool call a weak model wrote as text ran nothing and is not for reading.
                    const words = mine ? part.text : withoutPseudoToolCalls(part.text);
                    if (!words.trim()) return null;
                    return (
                        <MessageContent key={index} from={from}>
                            {mine ? (
                                <SentWords>{words}</SentWords>
                            ) : (
                                <MessageResponse>{citeSources(words, sources)}</MessageResponse>
                            )}
                        </MessageContent>
                    );
                }
                if (isTask(part)) {
                    const run = taskRuns.get(index);
                    if (run) {
                        const members = run.flatMap((at) => {
                            const step = actionOfPart(message.parts[at]!, at);
                            return step ? [step] : [];
                        });
                        return members.length > 0 ? (
                            <ActionGroupView
                                key={`tasks-${index}`}
                                group={{ id: members[0]!.id, family: "task", steps: members }}
                                // Open while they run, folded to one line once the answer is in.
                                defaultOpen={streaming}
                            >
                                {run.map((at) => taskCard(message.parts[at]!, at))}
                            </ActionGroupView>
                        ) : null;
                    }
                    if (inTaskRun.has(index)) return null;
                    return taskCard(part, index);
                }
                if (isAskPart(part)) {
                    const tool = part as unknown as ToolPart;
                    if (tool.state === "input-streaming") return null;
                    return (
                        <AskChip
                            key={index}
                            input={tool.input}
                            output={tool.output}
                            waiting={last}
                        />
                    );
                }
                if (part.type === `tool-${POLAR_OFFER_AGENT_TOOL}`) {
                    const tool = part as unknown as ToolPart;
                    const offer =
                        tool.state === "output-available" ? agentOfferOf(tool.input) : null;
                    return offer ? <AgentOfferCard key={index} offer={offer} /> : null;
                }
                if (isFormPart(part)) {
                    const tool = part as unknown as ToolPart;
                    if (tool.state === "input-streaming") return <VisualDrawing key={index} />;
                    if (tool.state === "output-error") return null;
                    return (
                        <PolarFormView
                            key={index}
                            input={tool.input}
                            sent={formReplies?.get(tool.toolCallId) ?? null}
                            disabled={busy || !onSubmitForm}
                            onSubmit={(values) =>
                                onSubmitForm?.(tool.toolCallId, tool.input, values)
                            }
                        />
                    );
                }
                if (isMediaPart(part)) {
                    return <MediaPart key={index} part={part} />;
                }
                if (drawn(part)) {
                    const tool = part as unknown as ToolPart;
                    if (isUiPart(part)) {
                        // Drawn as it streams: whatever of the tree is complete so far.
                        const tree = (
                            <UiTreeView
                                key={index}
                                input={tool.input}
                                onAction={busy ? undefined : onAsk}
                            />
                        );
                        return tool.state === "input-streaming" && !tool.input ? (
                            <VisualDrawing key={index} />
                        ) : (
                            tree
                        );
                    }
                    const writing = tool.state === "input-streaming";
                    const visual = writing ? visualBeingWritten(tool.input) : visualOf(tool.input);
                    if (writing && !visual) return <VisualDrawing key={index} />;
                    return visual ? (
                        <PolarVisualView
                            key={index}
                            visual={visual}
                            writing={writing}
                            live={!!onAsk}
                            onAsk={busy ? undefined : onAsk}
                        />
                    ) : null;
                }
                const found = toolOf(part);
                if (found) {
                    const { tool, name } = found;
                    const described = tools[name];
                    // An approval the gate gave by itself (a grant, the mode, a trusted
                    // site) is no question: the step reads as any other.
                    if (tool.approval && !tool.approval.isAutomatic) {
                        return (
                            <Fragment key={index}>
                                <Confirmation
                                    state={tool.state}
                                    approval={tool.approval}
                                    action={stepTitle(name, tool.input)}
                                    affects={
                                        name === "polar_remember" || name === "polar_update_memory"
                                            ? affectedBy({
                                                  // A note's one line says what is saved; a save
                                                  // from before notes had only its sentence.
                                                  name: memoryApprovalLine(tool.input)
                                              })
                                            : affectedBy(tool.input)
                                    }
                                    destructive={
                                        described?.destructive ??
                                        (name !== "polar_remember" &&
                                            name !== "polar_update_memory" &&
                                            !isWebTool(name) &&
                                            !isBrowserTool(name) &&
                                            !isComputerTool(name))
                                    }
                                    input={tool.input}
                                    tool={
                                        described?.writes && described.grantable !== false
                                            ? name
                                            : undefined
                                    }
                                    onApprove={() => tool.approval && onApprove(tool.approval.id, true)}
                                    onReject={() => tool.approval && onApprove(tool.approval.id, false)}
                                    site={approvalSiteOf(name, tool.input) || undefined}
                                    siteRead={name === READ_TOOL}
                                    failure={failureOf(tool)}
                                    command={commandCardOf(
                                        name,
                                        tool.input,
                                        polarState?.server ?? null
                                    )}
                                    onAlwaysServer={() =>
                                        tool.approval &&
                                        onApprove(
                                            tool.approval.id,
                                            true,
                                            serverCommand.ALWAYS_SERVER_REASON
                                        )
                                    }
                                    onAlwaysSite={
                                        trustAllowed
                                            ? () =>
                                                  tool.approval &&
                                                  onApprove(tool.approval.id, true, ALWAYS_SITE_REASON)
                                            : undefined
                                    }
                                    onAlwaysSubdomains={
                                        // Only where "*.site" is a pattern Polar can store
                                        // (not an address, not a single label).
                                        trustAllowed &&
                                        normalizeDomainPattern(`*.${approvalSiteOf(name, tool.input)}`)
                                            ? () =>
                                                  tool.approval &&
                                                  onApprove(
                                                      tool.approval.id,
                                                      true,
                                                      ALWAYS_SUBDOMAINS_REASON
                                                  )
                                            : undefined
                                    }
                                />
                                {appCallOf(tool.output) ? resultView(part, index) : null}
                            </Fragment>
                        );
                    }
                    // A failed call stays in view, opened: it may be why the
                    // answer reads the way it does.
                    return renderTool(part, index, true);
                }
                return null;
            })}
            {sources.length > 0 ? (
                <WebSources sources={sources} calls={webCallsOf(message.parts as never)} />
            ) : null}
            {gaps.map((gap) => (
                <GithubAppGapNotice
                    key={gapIdentity(gap)}
                    gap={gap}
                    onCheckAgain={!streaming && last && !busy ? () => onRegenerate({}) : undefined}
                    onUseBrowser={!streaming && last && !busy ? onAsk : undefined}
                />
            ))}
            {/* The browser tool found no extension connected: the step that
                connects one, as a button. */}
            {!mine && noBrowserIn(message.parts as never) ? (
                <div className="flex flex-wrap items-center gap-2 text-sm text-foreground-muted">
                    <span className="min-w-0">{t("web.browserMissing")}</span>
                    <Button size="sm" variant="outline" asChild>
                        <a href="/account/downloads">{t("web.browserConnect")}</a>
                    </Button>
                </div>
            ) : null}
            {/* A turn that ended on its steps with nothing said is named, so
                the empty space under them never reads as an answer. */}
            {unanswered ? (
                <div className="flex flex-wrap items-center gap-2 text-sm text-foreground-muted">
                    <span>{t("errors.unanswered")}</span>
                    {last && !busy ? (
                        <Button size="sm" variant="outline" onClick={() => onRegenerate({})}>
                            {t("errors.provider.retry")}
                        </Button>
                    ) : null}
                </div>
            ) : null}
            {!streaming ? (
                <MessageToolbar
                    mine={mine}
                    compact={compact}
                    shown={last || tap.revealed}
                    lead={
                        version.total > 1 ? (
                            <MessageBranchSelector
                                current={version.current}
                                total={version.total}
                                onPrevious={() => onVersion(-1)}
                                onNext={() => onVersion(1)}
                            />
                        ) : null
                    }
                    entries={entries}
                    again={
                        !mine && last && !busy ? (
                            <answerActions.RegenerateMenu
                                providers={providers}
                                currentModel={typeof meta.model === "string" ? meta.model : null}
                                onRegenerate={onRegenerate}
                            />
                        ) : null
                    }
                    meta={answeredLine}
                />
            ) : null}
        </Message>
    );
}

/** A server command as its card shows it: the exact text, where, and as whom. */
function commandCardOf(
    name: string,
    input: unknown,
    bound: PolarServerBinding | null
): { text: string; cwd: string | null; server: string; root: boolean } | undefined {
    const run = serverCommand.serverCommandOf(name, input);
    if (!run) return undefined;
    const serverId = run.serverId ?? bound?.id ?? "";
    const onBound = bound !== null && bound.id === serverId;
    return {
        text: run.command,
        cwd: run.cwd,
        server: onBound ? bound.name : serverId,
        root: run.root || (onBound && bound.root && !(input as { account?: unknown }).account)
    };
}

/** A staged file, as a queued message keeps it. */
function queuedFileOf(file: {
    mediaType: string;
    filename?: string;
    url: string;
    size?: number;
}): QueuedFile {
    return {
        mediaType: file.mediaType,
        url: file.url,
        ...(file.filename ? { filename: file.filename } : {}),
        ...(file.size !== undefined ? { size: file.size } : {})
    };
}

/** A queued file, as the message part it was when it was attached. */
function filePartOf(file: QueuedFile) {
    return {
        type: "file" as const,
        mediaType: file.mediaType,
        filename: file.filename,
        url: file.url,
        ...(file.size !== undefined ? { providerMetadata: { polaris: { size: file.size } } } : {})
    };
}
