"use client";

/**
 * The server console: the container's own output, and a line to type into it.
 *
 * Commands go over RCON, which answers - so the reply is shown against the
 * command that caused it rather than left for the operator to find in the log,
 * where a command that was refused looks exactly like one that was never sent.
 *
 * Two things sit around the input, and they are deliberately not the same thing.
 * The kept commands are the server's: the lines this particular server
 * is run with, stored on the install, so they survive a reload, a different
 * browser and a second operator. The history is one person's typing at one
 * keyboard, so it stays in that browser - but it is on screen now rather than
 * only reachable by pressing the up arrow, which is a feature nobody finds.
 *
 * Several lines can be run as one sequence ("Run several", or pasting more than
 * one line into the box): sent one after another, each waiting for the last,
 * with `wait 10` lines for the pauses between them - see `console-queue`.
 */

import { GAME_RULES } from "../../lib/minecraft/rules";
import { incompatibleClients } from "../../lib/minecraft/join-refusals";
import { type GameText, useGameText, useSchemaText } from "../game-text";
import { applyCompletion, completeConsole, type ConsoleGame } from "../../lib/console-complete";
import { recentItemsAction, sendConsoleCommandAction } from "./minecraft-actions";
import {
    AlertTriangle,
    CornerDownLeft,
    Download,
    History,
    ListOrdered,
    Plus,
    RefreshCw,
    Repeat,
    Square,
    Trash2
} from "lucide-react";
import {
    MAX_CONSOLE_LINE,
    commandCount,
    parseQueue,
    type QueueStep
} from "../../lib/console-queue";
import * as consoleActions from "./console-actions";
import {
    isSequence,
    keptPress,
    normalizeCommandText,
    placeholderRange,
    type SavedCommand
} from "../../lib/console-commands";
import type { ConsoleSchedule } from "../../lib/console-schedule";
import { KeepCommandDialog, type KeepDraft } from "./console-keep-dialog";
import { RunCommandDialog, type RunChoice, type ScheduleChoice } from "./console-run-dialog";
import { ConsoleSchedules } from "./console-schedules";
import {
    ConsoleRepeats,
    REPEAT_DRAFT,
    RepeatFields,
    readRepeatDraft,
    type RepeatDraft
} from "./console-repeats";
import type { ConsoleRepeatView } from "../../lib/console-repeat";
import { KeptCommandsMenu, duplicateDraft } from "./console-kept-menu";
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useTransition,
    type KeyboardEvent,
    type ReactNode
} from "react";
import {
    Button,
    Card,
    CardBody,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Input,
    Textarea,
    cn,
    pollWhileVisible,
    useOptimisticRemove
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { useConsoleStream, type ConsoleStatus } from "./use-console-stream";

const { TerminalView } = hostUi.terminalView;
const { writeSnapshot } = hostUi.snapshotCache;
const { useKeptSnapshot } = hostUi.liveRead;
const { mergeUnchanged } = hostUi.structuralMerge;

/** How old the kept commands may be and still paint first on a revisit. */
const KEPT_COMMANDS_MS = 24 * 3_600_000;

/** How often the scheduled commands are read again while the console is open:
 *  the sweep that runs them moves once a minute. */
const SCHEDULES_EVERY_MS = 60_000;

/** How often this server's repeats are read again: often while one runs, so
 *  its count moves, and now and then otherwise, to show one started elsewhere. */
const REPEATS_RUNNING_MS = 2_000;
const REPEATS_IDLE_MS = 15_000;

/** One command and what the server said back. */
interface Reply {
    readonly command: string;
    readonly output: string;
    readonly failed: boolean;
}

const KEPT_REPLIES = 12;

/** How many past commands are remembered, and where.
 *
 *  Kept in the browser rather than on the server: this is one person's habits at
 *  one keyboard, not a property of the server, and a shared history would put one
 *  operator's typing in front of another's. Per server, because the commands people
 *  run on one are not the commands they run on another. */
const KEPT_HISTORY = 50;
const historyKey = (installedAppId: string): string => `polaris.console.history.${installedAppId}`;

function readHistory(installedAppId: string): string[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = window.localStorage.getItem(historyKey(installedAppId));
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed)
            ? parsed.filter((entry): entry is string => typeof entry === "string")
            : [];
    } catch {
        return [];
    }
}

function writeHistory(installedAppId: string, history: readonly string[]): void {
    try {
        window.localStorage.setItem(historyKey(installedAppId), JSON.stringify(history));
    } catch {
        // A browser with storage turned off still gets the history for this
        // sitting; it simply does not outlive the tab.
    }
}

export function GameConsole({
    installedAppId,
    applicationId,
    running,
    logName = "minecraft",
    hint,
    game = "java",
    players = []
}: {
    installedAppId: string;
    applicationId: string | null;
    running: boolean;
    /** Which command table to complete from. The three do not share a command. */
    game?: ConsoleGame;
    /** Who is on, for the arguments that name a player. The panel is already
     *  drawing this list, so completing from it costs nothing. */
    players?: readonly string[];
    /** What a downloaded copy of the log is called. */
    logName?: string;
    /** An example command, in the language of the game this console is attached
     *  to - the two do not share a single command. */
    hint?: string;
}) {
    const schemaText = useSchemaText();
    const t = useGameText("games");
    // A line typed at the terminal's own prompt goes the way the box's does.
    const submitTyped = useRef<(line: string) => void>(() => undefined);
    const { transport, transportKey, status, log, refresh, writeReply } = useConsoleStream({
        installedAppId,
        applicationId,
        running,
        history: () => history.current,
        onSubmit: (typed) => submitTyped.current(typed)
    });
    // Polaris's own variables are Minecraft's; on another game only the
    // person's own apply.
    const edition = game === "java" || game === "bedrock" ? game : null;
    // Only a Java server runs a mod loader that turns clients away for their mods.
    const refused = useMemo(() => (game === "java" ? incompatibleClients(log) : null), [game, log]);
    const [line, setLine] = useState("");
    const [replies, setReplies] = useState<Reply[]>([]);
    const [pending, startTransition] = useTransition();
    // Command history, newest last, walked with the arrow keys like a shell. Read
    // back from the browser, so it survives the reload that used to empty it. Held
    // as a ref for the arrows - which must not re-render on every keystroke - and
    // mirrored into state for the menu that draws it.
    const history = useRef<string[]>([]);
    const [past, setPast] = useState<readonly string[]>([]);
    const cursor = useRef<number | null>(null);
    const input = useRef<HTMLInputElement | null>(null);
    const [caret, setCaret] = useState(0);
    const [items, setItems] = useState<readonly string[]>([]);
    /** Which suggestion is highlighted, or none - when none, the arrows walk the
     *  history instead, which is what they did before any of this. */
    const [choice, setChoice] = useState<number | null>(null);
    // The kept commands this tab last read paint first, so their buttons are there
    // at once on a revisit; the read below replaces them when they moved.
    const savedKey = `console-commands:${installedAppId}`;
    const [saved, setSaved] = useState<readonly SavedCommand[]>([]);
    useKeptSnapshot<readonly SavedCommand[]>(savedKey, KEPT_COMMANDS_MS, (kept) =>
        setSaved((current) => (current.length > 0 ? current : kept.value))
    );
    // Whether this visit's own list has answered. The kept buttons only paint: one
    // may have been changed or forgotten since, so none of them runs, opens or is
    // edited until then.
    const [heard, setHeard] = useState(false);
    // Every list the server hands back is kept, including the one a save or a
    // forget returns, so a command forgotten here never comes back on a revisit.
    useEffect(() => {
        if (heard) writeSnapshot(savedKey, saved);
    }, [heard, savedKey, saved]);
    /** The kept command being written, or null while the dialog is shut. */
    const [keeping, setKeeping] = useState<KeepDraft | null>(null);
    const [keepError, setKeepError] = useState("");
    /** The kept command being run with values, or scheduled; null while shut. */
    const [asking, setAsking] = useState<{
        entry: SavedCommand;
        mode: "run" | "schedule";
        repeat?: boolean;
    } | null>(null);
    const [askError, setAskError] = useState("");
    const [schedules, setSchedules] = useState<readonly ConsoleSchedule[]>([]);
    const savedRemoval = useOptimisticRemove(saved, (entry) => entry.id);
    const scheduleRemoval = useOptimisticRemove(schedules, (entry) => entry.id);
    /** The repeats on this server, whoever started them. */
    const [repeatList, setRepeatList] = useState<readonly ConsoleRepeatView[]>([]);
    /** The typed line being set to repeat, or null while that dialog is shut. */
    const [repeating, setRepeating] = useState<{ line: string; draft: RepeatDraft } | null>(null);
    const [repeatError, setRepeatError] = useState("");
    const repeatRunning = repeatList.some((one) => one.ended === null);
    /** The block being written in "Run several", or null while it is shut. */
    const [batch, setBatch] = useState<string | null>(null);
    /** Where a running sequence is, or null when none is. `waiting` is what is
     *  left of the current pause, in milliseconds. */
    const [queue, setQueue] = useState<{ done: number; total: number; waiting: number } | null>(
        null
    );
    const stopQueue = useRef(false);
    const queueRunning = useRef(false);
    const parsedBatch = useMemo(
        () => (batch === null ? null : parseQueue(batch, MAX_CONSOLE_LINE)),
        [batch]
    );

    useEffect(() => {
        history.current = readHistory(installedAppId);
        setPast(history.current);
    }, [installedAppId]);

    useEffect(() => {
        let live = true;
        const read = () =>
            void consoleActions.listConsoleSchedulesAction(installedAppId).then((answer) => {
                if (live) setSchedules(answer.schedules);
            });
        read();
        const stopPolling = pollWhileVisible(read, SCHEDULES_EVERY_MS);
        return () => {
            live = false;
            stopPolling();
        };
    }, [installedAppId]);

    useEffect(() => {
        let live = true;
        const read = () =>
            void consoleActions.listConsoleRepeatsAction(installedAppId).then((answer) => {
                if (live) setRepeatList(answer.repeats);
            });
        read();
        // Resting while hidden, like the schedules above, and reading on return.
        const stopPolling = pollWhileVisible(
            read,
            repeatRunning ? REPEATS_RUNNING_MS : REPEATS_IDLE_MS
        );
        return () => {
            live = false;
            stopPolling();
        };
    }, [installedAppId, repeatRunning]);

    useEffect(() => {
        void consoleActions.listConsoleCommandsAction(installedAppId).then((answer) => {
            setSaved((current) =>
                mergeUnchanged<readonly SavedCommand[]>(current, answer.commands)
            );
            setHeard(true);
        });
    }, [installedAppId]);

    // The items this server has actually been handing out, which is a far better
    // list to complete from than every item in the game: somebody who gave out
    // diamonds yesterday is giving out diamonds today.
    useEffect(() => {
        // Only Minecraft hands out items, so only Minecraft has a list of the ones
        // this server has been handing out.
        if (game !== "java" && game !== "bedrock") return;
        void recentItemsAction(installedAppId).then((answer) => setItems(answer.items));
    }, [installedAppId, game]);

    const rules = useMemo(() => GAME_RULES.map((rule) => rule.id), []);
    const completion = useMemo(
        () => completeConsole(line, caret, { game, players, items, rules }),
        [line, caret, game, players, items, rules]
    );
    /** Only worth drawing when it would say something the typist does not already
     *  know: a single option identical to what is typed is not a suggestion. */
    const suggestions = useMemo(
        () =>
            completion.options.length === 1 && completion.options[0] === completion.token
                ? []
                : completion.options,
        [completion]
    );

    const put = useCallback((next: { line: string; caret: number }) => {
        setLine(next.line);
        setCaret(next.caret);
        // The caret has to be moved on the element itself; React only owns the
        // value. Done after paint, or it is set on the old text and jumps back.
        requestAnimationFrame(() => input.current?.setSelectionRange(next.caret, next.caret));
    }, []);

    /** Put a whole command in the box, with the blank to fill in selected when it
     *  has one - which is the only reason anybody would want the caret anywhere
     *  but the end. */
    const load = useCallback((command: string) => {
        setLine(command);
        setChoice(null);
        const blank = placeholderRange(command);
        setCaret(blank ? blank.end : command.length);
        requestAnimationFrame(() => {
            input.current?.focus();
            if (blank) input.current?.setSelectionRange(blank.start, blank.end);
            else input.current?.setSelectionRange(command.length, command.length);
        });
    }, []);

    const accept = useCallback(
        (option: string) => {
            put(applyCompletion(line, completion, option));
            setChoice(null);
        },
        [line, completion, put]
    );

    const submit = useCallback(
        (raw: string) => {
            const command = raw.trim();
            if (command.length === 0) return;
            history.current = [
                ...history.current.filter((item) => item !== command),
                command
            ].slice(-KEPT_HISTORY);
            setPast(history.current);
            cursor.current = null;
            setChoice(null);
            writeHistory(installedAppId, history.current);
            setLine("");
            setCaret(0);
            startTransition(async () => {
                const result = await sendConsoleCommandAction(installedAppId, command);
                const output = result.error ?? (result.output || t("console.sentNoReply"));
                const failed = Boolean(result.error) || result.refused === true;
                setReplies((current) =>
                    [...current, { command, output, failed }].slice(-KEPT_REPLIES)
                );
                // The command usually produced log output too; show it without
                // waiting for the next poll.
                void refresh();
            });
        },
        [installedAppId, refresh]
    );
    submitTyped.current = submit;

    // Every answer lands in the terminal, below the output it came with.
    const written = useRef<Reply | null>(null);
    useEffect(() => {
        const from = written.current ? replies.indexOf(written.current) + 1 : 0;
        for (const reply of replies.slice(from)) writeReply(reply.command, reply.output, reply.failed);
        written.current = replies.at(-1) ?? null;
    }, [replies, writeReply]);

    /** Put a command where the arrows and the history menu find it again. */
    const remember = useCallback(
        (command: string) => {
            history.current = [
                ...history.current.filter((item) => item !== command),
                command
            ].slice(-KEPT_HISTORY);
            setPast(history.current);
            writeHistory(installedAppId, history.current);
        },
        [installedAppId]
    );

    /**
     * Run a sequence: each command waits for the one before it to be answered,
     * and a `wait` step holds the next one back. A command the server refuses is
     * shown and the rest still run - a title that failed is no reason not to
     * unfreeze the players - and Stop ends it between two steps.
     */
    const runQueue = useCallback(
        async (steps: readonly QueueStep[]) => {
            if (queueRunning.current) return;
            queueRunning.current = true;
            const total = commandCount(steps);
            stopQueue.current = false;
            setQueue({ done: 0, total, waiting: 0 });
            let done = 0;
            for (const step of steps) {
                if (stopQueue.current) break;
                if (step.kind === "wait") {
                    const until = Date.now() + step.ms;
                    // In slices, so Stop is answered within a moment rather than
                    // at the end of a ten-second pause, and the countdown moves.
                    while (!stopQueue.current && Date.now() < until) {
                        setQueue({ done, total, waiting: until - Date.now() });
                        await new Promise((resolve) =>
                            setTimeout(resolve, Math.min(250, until - Date.now()))
                        );
                    }
                    setQueue({ done, total, waiting: 0 });
                    continue;
                }
                remember(step.line);
                const result = await sendConsoleCommandAction(installedAppId, step.line).catch(
                    () =>
                        ({ error: t("console.theServerDidNotAnswer") }) as {
                            output?: string;
                            error?: string;
                            refused?: boolean;
                        }
                );
                done += 1;
                setQueue({ done, total, waiting: 0 });
                setReplies((current) =>
                    [
                        ...current,
                        {
                            command: step.line,
                            output: result.error ?? (result.output || t("console.sentNoReply")),
                            failed: Boolean(result.error) || result.refused === true
                        }
                    ].slice(-KEPT_REPLIES)
                );
            }
            if (stopQueue.current && done < total) {
                setReplies((current) =>
                    [
                        ...current,
                        {
                            command: t("console.runSeveral"),
                            output: t("console.stoppedAfter", { done, total }),
                            failed: true
                        }
                    ].slice(-KEPT_REPLIES)
                );
            }
            queueRunning.current = false;
            setQueue(null);
            void refresh();
        },
        [installedAppId, refresh, remember]
    );

    /** Say a kept command could not be run, where it was pressed from. */
    const refuseKept = useCallback((entry: SavedCommand, why: string, inDialog: boolean) => {
        if (inDialog) {
            setAskError(why);
            return;
        }
        setReplies((current) =>
            [...current, { command: entry.label, output: why, failed: true }].slice(-KEPT_REPLIES)
        );
    }, []);

    /** A kept sequence with variables: the server fills every line in, and the
     *  console runs the steps it hands back the way it runs "Run several", so
     *  its pauses can be watched and stopped. */
    const runKeptSequence = useCallback(
        (entry: SavedCommand, choice: RunChoice, inDialog: boolean) => {
            startTransition(async () => {
                const result = await consoleActions
                    .keptStepsAction({ installedAppId, id: entry.id, ...choice })
                    .catch(() => ({ error: t("console.theServerDidNotAnswer"), steps: undefined }));
                if (result.error || !result.steps) {
                    refuseKept(entry, result.error ?? t("console.theServerDidNotAnswer"), inDialog);
                    return;
                }
                setAsking(null);
                void runQueue(result.steps);
            });
        },
        [installedAppId, refuseKept, runQueue, t]
    );

    /** A kept command with variables, filled in and sent by the server. */
    const runKept = useCallback(
        (entry: SavedCommand, choice: RunChoice, inDialog: boolean) => {
            setAskError("");
            const { repeatPlan, ...once } = choice;
            if (repeatPlan) {
                // Run by the server, timers and all: the dialog closes on it
                // starting and the list below shows where it is.
                startTransition(async () => {
                    const result = await consoleActions
                        .repeatKeptCommandAction({
                            installedAppId,
                            id: entry.id,
                            ...once,
                            repeat: repeatPlan
                        })
                        .catch(() => ({
                            error: t("console.theServerDidNotAnswer"),
                            repeats: undefined
                        }));
                    if (result.error || !result.repeats) {
                        refuseKept(
                            entry,
                            result.error ?? t("console.theServerDidNotAnswer"),
                            inDialog
                        );
                        return;
                    }
                    setRepeatList(result.repeats);
                    setAsking(null);
                });
                return;
            }
            if (isSequence(entry.command)) {
                runKeptSequence(entry, once, inDialog);
                return;
            }
            startTransition(async () => {
                const result = await consoleActions
                    .runKeptCommandAction({ installedAppId, id: entry.id, ...once })
                    .catch(() => ({
                        error: t("console.theServerDidNotAnswer"),
                        replies: undefined
                    }));
                if (result.error || !result.replies) {
                    // Shown in the dialog it was run from, and with the replies
                    // otherwise, so a refusal is never silent.
                    if (inDialog) {
                        setAskError(result.error ?? t("console.theServerDidNotAnswer"));
                        return;
                    }
                    setReplies((current) =>
                        [
                            ...current,
                            {
                                command: entry.command,
                                output: result.error ?? t("console.theServerDidNotAnswer"),
                                failed: true
                            }
                        ].slice(-KEPT_REPLIES)
                    );
                    return;
                }
                const sent = result.replies;
                setAsking(null);
                setReplies((current) =>
                    [
                        ...current,
                        ...sent.map((reply) => ({
                            command: reply.line,
                            output: reply.output || t("console.sentNoReply"),
                            failed: reply.failed
                        }))
                    ].slice(-KEPT_REPLIES)
                );
                void refresh();
            });
        },
        [installedAppId, refresh, t, runKeptSequence, refuseKept]
    );

    /** Pressing a kept command. One that asks for something opens the dialog that
     *  asks; one whose variables the server fills alone runs through it; one with
     *  a blank in it lands in the box with the blank selected, because sending
     *  `Broadcast <message>` verbatim is never what anybody meant; the rest run. */
    const pressSaved = useCallback(
        (entry: SavedCommand) => {
            const press = keptPress(entry, edition);
            if (press.kind === "ask") {
                setAskError("");
                setAsking({ entry, mode: "run" });
            } else if (press.kind === "fill") runKept(entry, { values: {}, target: null }, false);
            else if (press.kind === "batch") setBatch(entry.command);
            else if (press.kind === "refuse")
                refuseKept(entry, schemaText(press.problem) ?? press.problem, false);
            else if (press.kind === "queue") void runQueue(press.steps);
            else if (press.kind === "load") load(entry.command);
            else submit(entry.command);
        },
        [edition, load, refuseKept, runKept, runQueue, schemaText, submit]
    );

    function schedule(entry: SavedCommand, choice: ScheduleChoice): void {
        setAskError("");
        startTransition(async () => {
            const result = await consoleActions.scheduleKeptCommandAction({
                installedAppId,
                id: entry.id,
                ...choice
            });
            if (result.error || !result.schedules) {
                setAskError(result.error ?? t("console.keepFailed"));
                return;
            }
            setSchedules(result.schedules);
            setAsking(null);
        });
    }

    /** Start the typed line repeating, on the server. */
    function startRepeat(line: string, draft: RepeatDraft): void {
        const { plan } = readRepeatDraft(draft);
        if (!plan) return;
        setRepeatError("");
        startTransition(async () => {
            const result = await consoleActions
                .repeatConsoleLineAction({ installedAppId, line, repeat: plan })
                .catch(() => ({ error: t("console.theServerDidNotAnswer"), repeats: undefined }));
            if (result.error || !result.repeats) {
                setRepeatError(result.error ?? t("console.theServerDidNotAnswer"));
                return;
            }
            remember(line);
            setRepeatList(result.repeats);
            setRepeating(null);
            setLine("");
            setCaret(0);
        });
    }

    /** Stop a repeat: shown stopped at once, put back if the server says no. */
    function stopRepeat(id: string): void {
        const before = repeatList;
        setRepeatList((current) =>
            current.map((one) =>
                one.id === id && one.ended === null
                    ? { ...one, ended: "stopped", nextAt: null }
                    : one
            )
        );
        startTransition(async () => {
            const result = await consoleActions
                .stopConsoleRepeatAction(installedAppId, id)
                .catch(() => ({ error: t("consoleRepeat.stopFailed"), repeats: undefined }));
            if (result.repeats) {
                setRepeatList(result.repeats);
                return;
            }
            setRepeatList(before);
            setReplies((current) =>
                [
                    ...current,
                    {
                        command: t("consoleRepeat.running"),
                        output: result.error ?? t("consoleRepeat.stopFailed"),
                        failed: true
                    }
                ].slice(-KEPT_REPLIES)
            );
        });
    }

    function unschedule(id: string): void {
        void scheduleRemoval.remove(
            id,
            () => consoleActions.removeConsoleScheduleAction(installedAppId, id),
            {
                onRemoved: (answer) => {
                    const result = answer as { schedules?: ConsoleSchedule[] };
                    if (result.schedules) setSchedules(result.schedules);
                },
                onRefused: (message) =>
                    setReplies((current) =>
                        [
                            ...current,
                            {
                                command: t("consoleSchedule.scheduled"),
                                output: message,
                                failed: true
                            }
                        ].slice(-KEPT_REPLIES)
                    ),
                failure: t("consoleSchedule.stopFailed")
            }
        );
    }

    function keep(draft: KeepDraft): void {
        setKeepError("");
        startTransition(async () => {
            const result = await consoleActions.saveConsoleCommandAction({
                installedAppId,
                id: draft.id,
                label: draft.label,
                command: draft.command,
                variables: [...draft.variables]
            });
            if (result.error || !result.commands) {
                setKeepError(result.error ?? t("console.keepFailed"));
                return;
            }
            setSaved(result.commands);
            setHeard(true);
            setKeeping(null);
        });
    }

    function forget(id: string): void {
        void savedRemoval.remove(
            id,
            () => consoleActions.deleteConsoleCommandAction(installedAppId, id),
            {
                onRemoved: (answer) => {
                    const result = answer as { commands?: SavedCommand[] };
                    if (!result.commands) return;
                    setSaved(result.commands);
                    setHeard(true);
                    // Its schedules went with it.
                    setSchedules((current) => current.filter((one) => one.commandId !== id));
                }
            }
        );
    }

    function clearHistory(): void {
        history.current = [];
        setPast([]);
        cursor.current = null;
        writeHistory(installedAppId, []);
    }

    function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
        const open = suggestions.length > 0;

        // Tab is the one key that only ever means "finish this word".
        if (event.key === "Tab" && open) {
            event.preventDefault();
            accept(suggestions[choice ?? 0] ?? "");
            return;
        }
        if (event.key === "Escape" && choice !== null) {
            event.preventDefault();
            setChoice(null);
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();
            // Completes before it sends, rather than instead of sending: somebody
            // who has picked a suggestion and pressed Enter meant to take it, and
            // somebody who has not meant to send what they typed.
            if (open && choice !== null) {
                accept(suggestions[choice] ?? "");
                return;
            }
            submit(line);
            return;
        }
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;

        // The arrows belong to the suggestion list while it is showing something
        // chosen, and to the history otherwise.
        if (open) {
            event.preventDefault();
            const last = suggestions.length - 1;
            if (event.key === "ArrowDown")
                setChoice(choice === null ? 0 : Math.min(last, choice + 1));
            else setChoice(choice === null ? last : choice === 0 ? null : choice - 1);
            return;
        }

        if (history.current.length === 0) return;
        event.preventDefault();
        const last = history.current.length - 1;
        const next =
            event.key === "ArrowUp"
                ? Math.max(0, cursor.current === null ? last : cursor.current - 1)
                : cursor.current === null
                  ? null
                  : cursor.current >= last
                    ? null
                    : cursor.current + 1;
        cursor.current = next;
        const recalled = next === null ? "" : (history.current[next] ?? "");
        put({ line: recalled, caret: recalled.length });
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                {refused && (
                    <div
                        role="status"
                        className="flex items-start gap-2 rounded-md border border-warning-edge bg-warning-soft p-3 text-sm"
                    >
                        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
                        <div className="min-w-0">
                            <p className="font-medium">
                                {refused.players.length > 0
                                    ? t("console.incompatibleNamed", {
                                          names: refused.players.join(", ")
                                      })
                                    : t("console.incompatibleTitle")}
                            </p>
                            <p className="text-xs text-muted-foreground">
                                {t("console.incompatibleDetail")}
                            </p>
                        </div>
                    </div>
                )}

                <TerminalView
                    transport={transport}
                    transportKey={transportKey}
                    label={t("console.console")}
                    status={consoleStatusText(t, status, running)}
                    polarPlace={t("console.console")}
                    height="h-96"
                    toolbar={
                        <>
                            {status === "polling" && (
                                <Button
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => void refresh()}
                                    aria-label={t("console.refreshTheConsole")}
                                    title={t("console.refreshTheConsole")}
                                >
                                    <RefreshCw className="size-3.5" />
                                </Button>
                            )}
                            <Button
                                size="xs"
                                variant="ghost"
                                disabled={!log}
                                onClick={() => downloadLog(logName, log)}
                                aria-label={t("console.downloadLog")}
                                title={t("console.downloadLog")}
                            >
                                <Download className="size-3.5" />
                            </Button>
                        {/* The commands this server is run with, behind one button so a
                            long list neither pushes the console down nor wraps into a
                            wall of buttons. */}
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            {savedRemoval.items.length > 0 && (
                                <KeptCommandsMenu
                                    saved={savedRemoval.items}
                                    canRun={running && !pending && heard && queue === null}
                                    canManage={heard}
                                    onRun={pressSaved}
                                    onEdit={(entry) => {
                                        setKeepError("");
                                        setKeeping({
                                            id: entry.id,
                                            label: entry.label,
                                            command: entry.command,
                                            variables: entry.variables ?? []
                                        });
                                    }}
                                    onSchedule={(entry) => {
                                        setAskError("");
                                        setAsking({ entry, mode: "schedule" });
                                    }}
                                    onRepeat={(entry) => {
                                        setAskError("");
                                        setAsking({ entry, mode: "run", repeat: true });
                                    }}
                                    onLoad={(entry) =>
                                        isSequence(entry.command)
                                            ? setBatch(entry.command)
                                            : load(entry.command)
                                    }
                                    onDuplicate={(entry) => {
                                        setKeepError("");
                                        setKeeping(
                                            duplicateDraft(entry, (name) => t("console.copyName", { name }))
                                        );
                                    }}
                                    onForget={(entry) => forget(entry.id)}
                                />
                            )}
                            <Button
                                size="xs"
                                variant="ghost"
                                disabled={pending}
                                onClick={() => {
                                    setKeepError("");
                                    setKeeping({ label: "", command: line.trim(), variables: [] });
                                }}
                            >
                                <Plus className="size-3.5" /> {t("console.keepACommand")}
                            </Button>
                        </div>
                        </>
                    }
                />

                <ConsoleSchedules
                    schedules={scheduleRemoval.items}
                    pending={pending}
                    onRemove={unschedule}
                />

                <ConsoleRepeats list={repeatList} pending={pending} onStop={stopRepeat} />

                <div className="relative flex items-center gap-2">
                    {suggestions.length > 0 && (
                        // Above the box rather than at the caret. A list anchored to
                        // the caret has to measure text in a font it does not own,
                        // and being a few pixels wrong there is worse than being
                        // deliberately left-aligned here.
                        <ul className="absolute bottom-full start-0 z-10 mb-1 max-h-48 w-full max-w-md overflow-y-auto overscroll-contain rounded-md border border-border-strong bg-surface py-1 shadow-popover">
                            {suggestions.map((option, index) => (
                                <li key={option}>
                                    <button
                                        type="button"
                                        className={cn(
                                            "flex w-full px-3 py-1 text-start font-mono text-xs hover:bg-muted",
                                            index === choice && "bg-muted"
                                        )}
                                        // The press has to not steal focus from the
                                        // box, or the caret it is about to move is
                                        // somewhere else by the time it moves it.
                                        onMouseDown={(event) => event.preventDefault()}
                                        onClick={() => accept(option)}
                                    >
                                        {option}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    <Input
                        ref={input}
                        value={line}
                        // More than one line pasted is a sequence, not a command
                        // with newlines in it: opened in "Run several" to be
                        // looked at and sent, rather than squashed into one line.
                        onPaste={(event) => {
                            const pasted = event.clipboardData.getData("text");
                            const lines = pasted.split(/\r?\n/).filter((one) => one.trim());
                            if (lines.length < 2) return;
                            event.preventDefault();
                            setBatch(pasted.trim());
                        }}
                        onChange={(event) => {
                            setLine(event.target.value);
                            setCaret(event.target.selectionStart ?? event.target.value.length);
                            setChoice(null);
                        }}
                        onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
                        onBlur={() => setChoice(null)}
                        onKeyDown={onKeyDown}
                        placeholder={
                            running
                                ? (hint ?? t("console.defaultHint"))
                                : t("console.startTheServerToSend")
                        }
                        disabled={!running || pending || queue !== null}
                        aria-label={t("console.serverCommand")}
                        className="font-mono"
                    />
                    {/* What was typed here before, including before the last
                        reload. The arrows still walk it; this is so somebody who
                        does not know that can see it. */}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon"
                                aria-label={t("console.commandsYouHaveRun")}
                                title={t("console.commandsYouHaveRun")}
                            >
                                <History className="size-4" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            align="end"
                            className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto overscroll-contain"
                        >
                            <DropdownMenuLabel>{t("console.commandsYouHaveRun")}</DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            {past.length === 0 ? (
                                <DropdownMenuItem disabled>
                                    {t("console.nothingYet")}
                                </DropdownMenuItem>
                            ) : (
                                [...past].reverse().map((command, index) => (
                                    <DropdownMenuItem
                                        key={`${command}-${index}`}
                                        className="font-mono text-xs"
                                        onSelect={() => load(command)}
                                    >
                                        <span className="max-w-72 truncate" title={command}>
                                            {command}
                                        </span>
                                    </DropdownMenuItem>
                                ))
                            )}
                            {past.length > 0 && (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        className="text-danger"
                                        onSelect={clearHistory}
                                    >
                                        <Trash2 className="size-4" /> {t("console.clearTheHistory")}
                                    </DropdownMenuItem>
                                </>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("console.runSeveralCommands")}
                        title={t("console.runSeveralCommandsOneAfter")}
                        disabled={!running || queue !== null}
                        onClick={() => setBatch(line.trim())}
                    >
                        <ListOrdered className="size-4" />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("consoleRepeat.button")}
                        title={t("consoleRepeat.button")}
                        disabled={!running || queue !== null || line.trim().length === 0}
                        onClick={() => {
                            setRepeatError("");
                            setRepeating({
                                line: line.trim(),
                                draft: { ...REPEAT_DRAFT, on: true }
                            });
                        }}
                    >
                        <Repeat className="size-4" />
                    </Button>
                    <Button
                        onClick={() => submit(line)}
                        disabled={!running || pending || queue !== null || line.trim().length === 0}
                    >
                        <CornerDownLeft className="size-4" /> {t("console.send")}
                    </Button>
                </div>

                {queue && (
                    <div
                        role="status"
                        className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface px-3 py-2 text-sm"
                    >
                        <span className="text-muted-foreground">
                            {/* A pause before anything is sent is the "Start after" delay. */}
                            {queue.waiting > 0 && queue.done === 0
                                ? t("console.startingIn", {
                                      seconds: Math.ceil(queue.waiting / 1000)
                                  })
                                : queue.waiting > 0
                                  ? t("console.waitingSent", {
                                        seconds: Math.ceil(queue.waiting / 1000),
                                        done: queue.done,
                                        total: queue.total
                                    })
                                  : t("console.sending", {
                                        at: Math.min(queue.done + 1, queue.total),
                                        total: queue.total
                                    })}
                        </span>
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                                stopQueue.current = true;
                            }}
                        >
                            <Square className="size-3.5" /> {t("console.stop")}
                        </Button>
                    </div>
                )}

                {batch !== null && (
                    <Dialog open onOpenChange={(open: boolean) => !open && setBatch(null)}>
                        <DialogContent className="sm:max-w-2xl">
                            <DialogHeader>
                                <DialogTitle>{t("console.runSeveralCommands")}</DialogTitle>
                                <DialogDescription>
                                    {t.rich<ReactNode>("console.batchHelp", {
                                        wait: () => <code key="wait">wait 10</code>, // i18n-ignore: a command, typed as is
                                        hash: () => <code key="hash">#</code>
                                    })}
                                </DialogDescription>
                            </DialogHeader>
                            <Textarea
                                autoFocus
                                value={batch}
                                rows={12}
                                spellCheck={false}
                                className="font-mono text-xs"
                                // i18n-ignore: commands as the server takes them
                                placeholder={`title @a title {"text":"Reloading..."}\neffect give @a minecraft:slowness 10 255 true\nwait 10\ntitle @a title {"text":"Done!"}`}
                                onChange={(event) => setBatch(event.target.value)}
                                aria-label={t("console.commandsOnePerLine")}
                            />
                            {parsedBatch?.problem && batch.trim().length > 0 ? (
                                <p role="alert" className="text-sm text-danger">
                                    {schemaText(parsedBatch.problem)}
                                </p>
                            ) : parsedBatch && !parsedBatch.problem ? (
                                <p className="text-sm text-muted-foreground">
                                    {queueSummary(t, parsedBatch.steps)}
                                </p>
                            ) : null}
                            <DialogFooter>
                                <Button variant="ghost" onClick={() => setBatch(null)}>
                                    {t("console.cancel")}
                                </Button>
                                {/* The same block, kept as one command that runs it. */}
                                <Button
                                    variant="outline"
                                    disabled={
                                        pending || !parsedBatch || parsedBatch.problem !== null
                                    }
                                    onClick={() => {
                                        const block = normalizeCommandText(batch);
                                        setBatch(null);
                                        setKeepError("");
                                        setKeeping({ label: "", command: block, variables: [] });
                                    }}
                                >
                                    <Plus className="size-4" /> {t("console.keepThese")}
                                </Button>
                                <Button
                                    disabled={
                                        !running || !parsedBatch || parsedBatch.problem !== null
                                    }
                                    onClick={() => {
                                        if (!parsedBatch || parsedBatch.problem) return;
                                        const steps = parsedBatch.steps;
                                        setBatch(null);
                                        setLine("");
                                        void runQueue(steps);
                                    }}
                                >
                                    <ListOrdered className="size-4" />
                                    {parsedBatch && !parsedBatch.problem
                                        ? t("console.runCount", {
                                              count: commandCount(parsedBatch.steps)
                                          })
                                        : t("console.run")}
                                </Button>
                            </DialogFooter>
                        </DialogContent>
                    </Dialog>
                )}

                {repeating && (
                    <Dialog open onOpenChange={(open: boolean) => !open && setRepeating(null)}>
                        <DialogContent>
                            <DialogHeader>
                                <DialogTitle>{t("consoleRepeat.title")}</DialogTitle>
                                <DialogDescription
                                    className="min-w-0 truncate font-mono text-xs"
                                    title={repeating.line}
                                >
                                    {repeating.line}
                                </DialogDescription>
                            </DialogHeader>
                            <form
                                className="flex min-w-0 flex-col gap-3"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    startRepeat(repeating.line, repeating.draft);
                                }}
                            >
                                <RepeatFields
                                    draft={repeating.draft}
                                    toggle={false}
                                    onChange={(draft) =>
                                        setRepeating((current) =>
                                            current ? { ...current, draft } : current
                                        )
                                    }
                                />
                                {repeatError && (
                                    <p role="alert" className="text-sm text-danger">
                                        {repeatError}
                                    </p>
                                )}
                                <DialogFooter>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        onClick={() => setRepeating(null)}
                                    >
                                        {t("console.cancel")}
                                    </Button>
                                    <Button
                                        type="submit"
                                        aria-disabled={
                                            !running || !readRepeatDraft(repeating.draft).plan
                                        }
                                        disabled={pending}
                                        className="aria-disabled:opacity-50"
                                    >
                                        <Repeat className="size-4" /> {t("consoleRepeat.start")}
                                    </Button>
                                </DialogFooter>
                            </form>
                        </DialogContent>
                    </Dialog>
                )}

                {keeping && (
                    <KeepCommandDialog
                        initial={keeping}
                        edition={edition}
                        hint={hint}
                        pending={pending}
                        error={keepError}
                        onClose={() => setKeeping(null)}
                        onKeep={keep}
                    />
                )}

                {asking && (
                    <RunCommandDialog
                        entry={asking.entry}
                        mode={asking.mode}
                        repeatOn={asking.repeat}
                        edition={edition}
                        players={players}
                        pending={pending}
                        error={askError}
                        onClose={() => setAsking(null)}
                        onRun={(choice) => runKept(asking.entry, choice, true)}
                        onSchedule={(choice) => schedule(asking.entry, choice)}
                    />
                )}
            </CardBody>
        </Card>
    );
}

/** What a sequence will do, in one line under the box it is written in. */
/** The console's state, said in the terminal's header. */
function consoleStatusText(t: GameText<"games">, status: ConsoleStatus, running: boolean): string {
    if (status === "live") return t("console.live");
    if (status === "polling") return running ? t("console.live") : t("console.serverStopped");
    if (status === "refused") return t("console.noConsoleAccess");
    if (status === "ended") return running ? t("console.reconnecting") : t("console.serverStopped");
    return t("console.connecting");
}

/** Save what the console holds as a text file. */
function downloadLog(name: string, log: string): void {
    const url = URL.createObjectURL(new Blob([log], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}.log`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function queueSummary(t: GameText<"games">, steps: readonly QueueStep[]): string {
    const commands = commandCount(steps);
    const waited = steps.reduce((total, step) => total + (step.kind === "wait" ? step.ms : 0), 0);
    return waited > 0
        ? t("console.summaryWaiting", { count: commands, seconds: Math.round(waited / 100) / 10 })
        : t("console.summary", { count: commands });
}
