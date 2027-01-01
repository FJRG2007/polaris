"use client";

/**
 * Code's "/" list, on the same list and keys as Chat's: Code's own commands
 * (`lib/polar/code-commands`), the person's skills (a new task starts with the
 * one picked), their own commands, which are spelled out when the message
 * is sent, and Enigma's, handed to the session's agent as typed.
 */

import { useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Activity,
    Bot,
    CircleHelp,
    Coins,
    FolderPlus,
    Info,
    KeyRound,
    Palette,
    Plug,
    Stethoscope,
    Undo2,
    ClipboardCopy,
    Cpu,
    Download,
    Gauge,
    Eraser,
    FileDiff,
    FilePlus2,
    History,
    ListTodo,
    LogOut,
    MessageCircleQuestion,
    Brain,
    Minimize2,
    Pencil,
    Plus,
    ScanSearch,
    Scissors,
    ShieldCheck,
    SlidersHorizontal,
    Sparkles,
    Square,
    SquareSlash,
    Target,
    Wand2,
    Webhook
} from "lucide-react";
import * as polarSlash from "@/lib/polar/slash";
import * as codeCommands from "@/lib/polar/code-commands";
import * as enigmaSlash from "@/lib/polar/enigma-slash";
import type { PolarCommandRow } from "@/lib/polar/shared";
import type { Mention } from "@/lib/polar/menu/mentions";
import type { MenuGroupId } from "@/lib/polar/menu/rows";
import type { MenuScope } from "@/components/polar/menu/use-menu-groups";
import type { MenuOption } from "@/components/polar/menu/composer-menu";
import { useComposerMenu } from "@/components/polar/menu/use-composer-menu";
import type { ConversationServers } from "@/components/polar/menu/menu-store";

type CodeCommand = codeCommands.CodeCommand;

const COMMAND_ICONS: Record<CodeCommand, MenuOption["icon"]> = {
    help: CircleHelp,
    new: Plus,
    resume: History,
    model: Cpu,
    clear: Eraser,
    compact: Minimize2,
    review: ScanSearch,
    "security-review": ShieldCheck,
    init: FilePlus2,
    stop: Square,
    rename: Pencil,
    diff: FileDiff,
    context: Gauge,
    export: Download,
    memory: Brain,
    goal: Target,
    plan: ListTodo,
    simplify: Scissors,
    copy: ClipboardCopy,
    btw: MessageCircleQuestion,
    config: SlidersHorizontal,
    hooks: Webhook,
    cost: Coins,
    effort: Activity,
    permissions: KeyRound,
    agents: Bot,
    mcp: Plug,
    rewind: Undo2,
    "add-dir": FolderPlus,
    status: Info,
    todos: ListTodo,
    doctor: Stethoscope,
    "output-style": Palette,
    skills: Wand2,
    exit: LogOut
};

/** The commands Polaris's own agent added, worded under `polar.nativeParity.commands`. */
const NATIVE_LINES = {
    cost: "cost",
    effort: "effort",
    permissions: "permissions",
    agents: "agents",
    mcp: "mcp",
    rewind: "rewind",
    "add-dir": "addDir",
    status: "status",
    todos: "todos",
    doctor: "doctor",
    "output-style": "outputStyle",
    skills: "skills"
} as const satisfies Partial<Record<CodeCommand, string>>;

type NativeLine = keyof typeof NATIVE_LINES;
type CommandLine =
    Exclude<CodeCommand, "security-review" | NativeLine> | "securityReview" | "clearDraft";

/** The catalog key of a command's line, under `polar`. */
function commandKey(command: CodeCommand, place: codeCommands.CodeCommandPlace): string {
    if (command in NATIVE_LINES)
        return `nativeParity.commands.${NATIVE_LINES[command as NativeLine]}`;
    if (command === "clear" && place === "start") return "slash.code.clearDraft";
    const line: CommandLine =
        command === "security-review" ? "securityReview" : (command as CommandLine);
    return `slash.code.${line}`;
}

export interface CodeSlashSkill {
    readonly name: string;
    readonly description: string;
}

export type CodeSlashMatch =
    | { kind: "command"; command: CodeCommand }
    | { kind: "skill"; skill: CodeSlashSkill }
    | { kind: "own"; row: PolarCommandRow }
    | { kind: "enigma"; command: enigmaSlash.EnigmaSlashCommand };

export interface CodeMenuOptions {
    readonly slashGroups: readonly MenuGroupId[];
    readonly atGroups: readonly MenuGroupId[];
    readonly mentions: readonly Mention[];
    readonly onMentions: (mentions: Mention[]) => void;
    readonly scope?: MenuScope;
    readonly servers?: ConversationServers;
    readonly enabled?: boolean;
    /** Where the words go: a session's agent, or a Chat that has tools. */
    readonly surface?: "chat" | "session";
}

/** The rows that match what has been typed: Code's commands, the skills, the
 *  person's own, then Enigma's. One of theirs that shares a command's name is
 *  hidden by it, as in Chat, and Enigma's steps aside for any name above it. */
export function codeSlashMatches(
    input: string,
    skills: readonly CodeSlashSkill[],
    own: readonly PolarCommandRow[],
    commands: readonly CodeCommand[] = [],
    enigma: readonly enigmaSlash.EnigmaSlashCommand[] = []
): CodeSlashMatch[] {
    const query = polarSlash.slashQuery(input);
    if (query === null) return [];
    const taken = new Set<string>(commands);
    return [
        ...codeCommands
            .matchCodeCommands(input, commands)
            .map((command): CodeSlashMatch => ({ kind: "command", command })),
        ...polarSlash
            .rankedByShortcut(skills, (skill) => skill.name.toLowerCase(), query)
            .map((skill): CodeSlashMatch => ({ kind: "skill", skill })),
        ...polarSlash
            .rankedByShortcut(
                own.filter((row) => !taken.has(row.shortcut)),
                (row) => row.shortcut,
                query
            )
            .map((row): CodeSlashMatch => ({ kind: "own", row })),
        ...enigmaSlash
            .matchEnigmaCommands(
                input,
                enigma,
                new Set([
                    ...taken,
                    ...skills.map((skill) => skill.name),
                    ...own.map((row) => row.shortcut)
                ])
            )
            .map((command): CodeSlashMatch => ({ kind: "enigma", command }))
    ];
}

/**
 * The list and the keys it answers for one Code composer. `onSkill` is null
 * where a skill cannot be applied (a session already running). `commands` are
 * Code's own on offer here, and `onCommand` runs one, picked or typed whole.
 * `enigma` are Enigma's commands, sent to the session's agent as typed.
 */
export function useCodeSlash({
    value,
    onValueChange,
    skills,
    own,
    onSkill,
    place = "thread",
    commands = [],
    enigma = [],
    onCommand,
    menu
}: {
    value: string;
    onValueChange: (value: string) => void;
    skills: readonly CodeSlashSkill[];
    own: readonly PolarCommandRow[];
    onSkill: ((name: string) => void) | null;
    place?: codeCommands.CodeCommandPlace;
    commands?: readonly CodeCommand[];
    enigma?: readonly enigmaSlash.EnigmaSlashCommand[];
    onCommand?: (command: CodeCommand, rest: string) => void;
    /** What the shared menu needs beyond Code's own "/" rows: the references
     *  and the server groups. Left out, only those rows are listed. */
    menu?: CodeMenuOptions;
}) {
    const t = useTranslations("polar");
    const found = codeSlashMatches(value, onSkill ? skills : [], own, commands, enigma);
    const items = found.map((match) =>
        match.kind === "command"
            ? {
                  key: `command:${match.command}`,
                  label: `/${match.command}`,
                  detail: t(commandKey(match.command, place) as never),
                  icon: COMMAND_ICONS[match.command]!,
                  group: t("slash.groups.code")
              }
            : match.kind === "skill"
              ? {
                    key: `skill:${match.skill.name}`,
                    label: `/${match.skill.name}`,
                    detail: match.skill.description || undefined,
                    icon: Wand2,
                    group: t("slash.groups.skills")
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
                      detail: match.row.prompt,
                      icon: SquareSlash,
                      group: t("slash.groups.own")
                  }
    );

    const pick = (index: number) => {
        const match = found[index];
        if (!match) return;
        if (match.kind === "command") {
            // One that takes words waits for them; the rest run at once.
            if (codeCommands.takesText(match.command)) return onValueChange(`/${match.command} `);
            onValueChange("");
            return onCommand?.(match.command, "");
        }
        if (match.kind === "skill") {
            onSkill?.(match.skill.name);
            onValueChange("");
            return;
        }
        // Enigma's command is sent as typed, with whatever follows its name.
        if (match.kind === "enigma") return onValueChange(`/${match.command.name} `);
        // The shortcut stays in the box; what is typed after it is added to
        // the command's words when the message is sent.
        onValueChange(`/${match.row.shortcut} `);
    };
    const complete = (index: number) => {
        const match = found[index];
        if (!match) return;
        if (match.kind === "skill") return pick(index);
        onValueChange(
            `/${match.kind === "command" ? match.command : match.kind === "enigma" ? match.command.name : match.row.shortcut} `
        );
    };

    const rows: MenuOption[] = items.map((item, index) => ({
        ...item,
        run: () => pick(index),
        complete: () => complete(index)
    }));
    const [ownMentions, setOwnMentions] = useState<Mention[]>([]);
    const shared = useComposerMenu({
        value,
        onValueChange,
        commands: rows,
        slashGroups: menu?.slashGroups ?? [],
        atGroups: menu?.atGroups ?? [],
        mentions: menu?.mentions ?? ownMentions,
        onMentions: menu?.onMentions ?? setOwnMentions,
        scope: menu?.scope,
        servers: menu?.servers,
        surface: menu?.surface ?? "session",
        enabled: menu?.enabled ?? true
    });

    return {
        list: shared.list,
        fields: shared.fields,
        marks: shared.marks,
        /** The references in the text, sent with it. */
        mentions: shared.active,
        textareaProps: shared.textareaProps,
        /** Runs the Code command the text is, typed whole; true when it was
         *  one, and then nothing is left to send as typed. */
        run: (text: string): boolean => {
            const typed = codeCommands.codeCommandIn(text, commands);
            if (!typed || !onCommand) return false;
            onCommand(typed.command, typed.rest);
            return true;
        },
        /** What to send: the person's command spelled out, else the text. */
        expand: (text: string) => polarSlash.withOwnCommand(text, own)
    };
}
