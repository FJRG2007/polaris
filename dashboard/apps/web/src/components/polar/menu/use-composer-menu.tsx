"use client";

/**
 * The "/" and "@" menus of one Polar composer: when they open, their groups,
 * the keys they answer, and what a pick does. Chat and Code pass their own "/"
 * commands and which server groups apply; everything else is shared, so the two
 * behave the same.
 */

import {
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type ReactNode,
    type RefObject
} from "react";
import {
    Bot,
    Code2,
    File,
    FileText,
    Folder,
    FolderKanban,
    MessageSquare,
    Plug,
    ScrollText,
    Sparkles,
    ToggleLeft,
    ToggleRight,
    User,
    Wrench,
    BookOpen,
    Monitor
} from "lucide-react";
import { menuTrigger } from "@/lib/polar/menu/trigger";
import { connectorServer } from "@/lib/polar/tool-servers";
import { expandTemplate } from "@/lib/polar/connectors/context";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    addMention,
    mentionSpans,
    mentionToken,
    removeToken,
    MENTIONS_MOST,
    type Mention,
    type MentionRef
} from "@/lib/polar/menu/mentions";
import { suggestionOptionId } from "@/components/rich-text/suggestion-list";
import type { MenuArgument, MenuGroupId, MenuRow } from "@/lib/polar/menu/rows";
import { ArgumentForm, MentionChips } from "@/components/polar/menu/mention-fields";
import { useMenuGroups, type MenuScope } from "@/components/polar/menu/use-menu-groups";
import {
    ComposerMenu,
    type MenuOption,
    type MenuStatus
} from "@/components/polar/menu/composer-menu";
import {
    readRecents,
    rememberPick,
    type ConversationServers
} from "@/components/polar/menu/menu-store";

const ICONS = {
    skill: Sparkles,
    server: Plug,
    tool: Wrench,
    prompt: ScrollText,
    file: File,
    folder: Folder,
    chat: MessageSquare,
    code: Code2,
    project: FolderKanban,
    agent: Bot,
    resource: FileText,
    person: User,
    knowledge: BookOpen,
    computer: Monitor
} as const;

const PAGE_STEP = 8;
const CONNECTORS_SETTINGS = "/polar/settings/connectors";

interface Asked {
    readonly title: string;
    readonly args: readonly MenuArgument[];
    readonly ref: MentionRef;
    readonly name: string;
    readonly key: string;
}

function step(options: readonly MenuOption[], from: number, by: number, wrap: boolean): number {
    const count = options.length;
    if (count === 0) return -1;
    let index = from;
    let left = Math.abs(by);
    const way = by < 0 ? -1 : 1;
    for (let tried = 0; tried < count * 2 && left > 0; tried++) {
        let next = index + way;
        if (next < 0 || next >= count) {
            if (!wrap) break;
            next = (next + count) % count;
        }
        index = next;
        if (!options[index]!.disabled) left--;
    }
    return options[index]?.disabled ? from : index;
}

export function useComposerMenu({
    value,
    onValueChange,
    textarea,
    commands,
    slashGroups,
    atGroups,
    scope = {},
    mentions,
    onMentions,
    servers,
    surface,
    enabled = true,
    onAttach,
    members
}: {
    value: string;
    onValueChange: (value: string) => void;
    textarea?: RefObject<HTMLTextAreaElement | null>;
    /** The side's own "/" rows, already matched and in their order. */
    commands: readonly MenuOption[];
    slashGroups: readonly MenuGroupId[];
    atGroups: readonly MenuGroupId[];
    scope?: MenuScope;
    mentions: readonly Mention[];
    onMentions: (mentions: Mention[]) => void;
    servers?: ConversationServers;
    /** Whether the message goes to Polar or to a session's own agent. */
    surface: "chat" | "session";
    enabled?: boolean;
    /** A Drive file that has to be attached rather than quoted. */
    onAttach?: (connectionId: string, path: string, name: string) => void;
    /** The agents of a group chat: "@" offers them first, as plain words the
     *  server reads to decide who answers. */
    members?: readonly { id: string; name: string }[];
}) {
    const t = useTranslations("polar");
    const listId = useId();
    const [activeKey, setActiveKey] = useState<string | null>(null);
    // Escape closes the list for the text it was open on.
    const [dismissed, setDismissed] = useState<string | null>(null);
    const [caret, setCaret] = useState<{ value: string; at: number }>({ value: "", at: 0 });
    const [composing, setComposing] = useState(false);
    const [drill, setDrill] = useState<{ id: string; name: string; enabled: boolean } | null>(null);
    const [asked, setAsked] = useState<Asked | null>(null);
    const own = useRef<HTMLTextAreaElement | null>(null);

    const at = caret.value === value ? caret.at : value.length;
    const found = composing || !enabled || asked ? null : menuTrigger(value, at);
    // A reference already in the box is not a search for another.
    const spans = mentionSpans(value, mentions);
    const inToken =
        found &&
        spans.some((span) => found.start >= span.start && at <= span.end && at > span.start);
    const trigger = inToken ? null : found;
    const kind = trigger?.kind ?? null;
    const query = trigger?.query ?? "";

    useEffect(() => setActiveKey(null), [kind, query, drill?.id]);
    useEffect(() => {
        if (kind !== "slash") setDrill(null);
    }, [kind]);

    const open = trigger !== null && dismissed !== value;
    const groups = !open
        ? []
        : drill
          ? (["tools"] as const)
          : kind === "slash"
            ? slashGroups
            : atGroups;
    const loaded = useMenuGroups(groups, query, scope, drill?.id ?? null);

    const box = () => textarea?.current ?? own.current;

    const pending = useRef<{ value: string; at: number } | null>(null);
    useLayoutEffect(() => {
        const wanted = pending.current;
        if (!wanted || wanted.value !== value) return;
        pending.current = null;
        box()?.focus();
        box()?.setSelectionRange(wanted.at, wanted.at);
    });

    const place = (next: string, position: number) => {
        pending.current = { value: next, at: position };
        onValueChange(next);
        setCaret({ value: next, at: position });
    };

    /** Puts a reference where the trigger was typed. */
    const insert = (ref: MentionRef, name: string, key: string) => {
        const added = addMention(mentions, ref, name);
        if (added.mentions.length > MENTIONS_MOST) return;
        const start = trigger?.start ?? value.length;
        const end = trigger?.end ?? value.length;
        const before = value.slice(0, start);
        const token = `${before && !/\s$/.test(before) && !trigger ? " " : ""}${mentionToken(added.mention)} `;
        const after = value.slice(end).replace(/^ /, "");
        onMentions(added.mentions);
        rememberPick(key, added.mention);
        setDrill(null);
        place(`${before}${token}${after}`, before.length + token.length);
    };

    const named = (name: string) => {
        const start = trigger?.start ?? value.length;
        const before = value.slice(0, start);
        const token = `@${name} `;
        const after = value.slice(trigger?.end ?? value.length).replace(/^ /, "");
        place(`${before}${token}${after}`, before.length + token.length);
    };
    const memberIds = new Set(members?.map((member) => member.id));
    const inGroup = (ref?: MentionRef) => ref?.kind === "agent" && memberIds.has(ref.id);

    const serverOn = (name: string, general: boolean) =>
        servers ? servers.isOn(connectorServer(name), general) : general;

    const optionOf = (row: MenuRow, group: string): MenuOption => {
        const base = { key: row.key, group, label: row.label, icon: ICONS[row.icon] };
        if (row.server) {
            const server = row.server;
            const note = !server.enabled
                ? t("menu.server.offEverywhere")
                : server.status === "sign_in"
                  ? t("menu.server.signIn")
                  : server.status === "error"
                    ? t("menu.server.error")
                    : !serverOn(row.label, true)
                      ? t("menu.server.off")
                      : t("menu.server.tools", { count: Number(row.detail) || 0 });
            const enter = () => {
                setDrill({ id: server.id, name: row.label, enabled: server.enabled });
                setActiveKey(null);
                if (value !== "/") place("/", 1);
            };
            return { ...base, detail: note, drills: true, run: enter };
        }
        if (row.ref?.kind === "tool" && surface === "session") {
            return {
                ...base,
                detail: t("menu.server.chatOnly"),
                disabled: true,
                run: () => undefined
            };
        }
        const run = () => {
            if (row.insert) {
                rememberPick(row.key);
                return place(row.insert, row.insert.length);
            }
            if (row.attach) {
                rememberPick(row.key);
                onAttach?.(row.attach.connectionId, row.attach.path, row.label);
                const start = trigger?.start ?? value.length;
                return place(
                    value.slice(0, start) + value.slice(trigger?.end ?? value.length),
                    start
                );
            }
            if (!row.ref) return;
            if (row.args?.length) {
                return setAsked({
                    title: row.label,
                    args: row.args,
                    ref: row.ref,
                    name: row.label,
                    key: row.key
                });
            }
            insert(row.ref, row.label.replace(/\/$/, ""), row.key);
        };
        return {
            ...base,
            detail: row.detail,
            disabled: Boolean(row.attach && !onAttach),
            run
        };
    };

    const options: MenuOption[] = [];
    const statuses: MenuStatus[] = [];
    if (open) {
        const recents = query === "" ? readRecents() : null;
        const recency = (key: string) => {
            const index = recents?.keys.indexOf(key) ?? -1;
            return index < 0 ? Number.MAX_SAFE_INTEGER : index;
        };
        if (drill) {
            const title = drill.name;
            const on = serverOn(drill.name, true);
            if (servers && surface === "chat" && drill.enabled) {
                options.push({
                    key: "server-switch",
                    group: title,
                    label: t("menu.server.use"),
                    detail: on ? t("menu.server.on") : t("menu.server.off"),
                    icon: on ? ToggleRight : ToggleLeft,
                    run: () => servers.set(connectorServer(drill.name), !on)
                });
            }
        } else if (kind === "slash") {
            options.push(...commands);
        }
        if (!drill && kind === "at" && members) {
            const wanted = query.toLocaleLowerCase();
            for (const member of members) {
                if (!member.name.toLocaleLowerCase().includes(wanted)) continue;
                options.push({
                    key: `member:${member.id}`,
                    group: t("menu.groups.group"),
                    label: member.name,
                    icon: ICONS.agent,
                    run: () => named(member.name)
                });
            }
        }
        if (!drill && kind === "at" && recents) {
            for (const mention of recents.mentions) {
                const ref = mention.ref;
                if (inGroup(ref)) continue;
                // A file of another session or repository is not this one's.
                if (ref.kind === "session-file" && ref.sessionId !== scope.sessionId) continue;
                if (ref.kind === "repo-file" && ref.repository !== scope.repository) continue;
                if (surface === "session" && ref.kind === "tool") continue;
                options.push({
                    key: `recent:${mention.label}`,
                    group: t("menu.groups.recent"),
                    label: mention.label,
                    detail: t(`menu.kinds.${ref.kind}`),
                    icon: ICONS[
                        ref.kind === "thread"
                            ? "chat"
                            : ref.kind === "session"
                              ? "code"
                              : ref.kind === "drive" ||
                                  ref.kind === "session-file" ||
                                  ref.kind === "repo-file"
                                ? "file"
                                : ref.kind
                    ],
                    run: () => insert(ref, mention.label, `recent:${mention.label}`)
                });
            }
        }
        for (const group of groups) {
            const state = loaded.stateOf(group);
            const title = drill ? drill.name : t(`menu.groups.${group}`);
            const rows = drill && !serverOn(drill.name, true) ? [] : state.rows;
            options.push(
                ...[...rows]
                    .sort((a, b) => recency(a.key) - recency(b.key))
                    // The side's own rows win a name: a built-in skill is not listed twice.
                    .filter(
                        (row) =>
                            !inGroup(row.ref) &&
                            !options.some((o) => o.label === row.label && group === "skills")
                    )
                    .map((row) => optionOf(row, title))
            );
            if (state.more) {
                options.push({
                    key: `more:${group}`,
                    group: title,
                    label: t("menu.more"),
                    icon: ICONS[group === "files" ? "folder" : "file"],
                    run: () => loaded.more(group)
                });
            }
            if (state.loading) statuses.push({ group: title, loading: true });
            else if (state.failed) {
                statuses.push({
                    group: title,
                    text: t("menu.failed"),
                    action: { label: t("menu.retry"), onSelect: loaded.retry }
                });
            } else if (state.problem) {
                const { code, name = "" } = state.problem;
                statuses.push(
                    code === "unavailable"
                        ? {
                              group: title,
                              text: t("menu.filesUnavailable"),
                              action: { label: t("menu.retry"), onSelect: loaded.retry }
                          }
                        : {
                              group: title,
                              text: t(`menu.problem.${code}`, { name }),
                              action: { label: t("menu.manage"), href: CONNECTORS_SETTINGS }
                          }
                );
            } else if (drill && rows.length === 0) {
                statuses.push({
                    group: title,
                    text: serverOn(drill.name, true) ? t("menu.noTools") : t("menu.server.offHint"),
                    action: { label: t("menu.manage"), href: CONNECTORS_SETTINGS }
                });
            }
        }
        const waiting = statuses.length > 0;
        if (kind === "at" && options.length === 0 && !waiting) {
            statuses.push({
                group: t("menu.title"),
                text: query.length < 2 ? t("menu.typeMore") : t("menu.nothing")
            });
        }
    }

    // Groups keep the order they were declared in, so a slow one fills its own
    // place rather than moving the others, and the keys walk what is drawn.
    const titles = drill
        ? [drill.name]
        : [
              ...(kind === "at"
                  ? [t("menu.groups.group"), t("menu.groups.recent")]
                  : commands.map((row) => row.group)),
              ...groups.map((group) => t(`menu.groups.${group}`))
          ];
    const order = [...new Set([...titles, ...options.map((option) => option.group)])];
    options.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));

    const shown = open && (options.length > 0 || statuses.length > 0 || drill !== null);
    const chosen = options.findIndex((o) => o.key === activeKey && !o.disabled);
    const highlight = chosen >= 0 ? chosen : options.findIndex((o) => !o.disabled);
    const setActive = (index: number) => setActiveKey(options[index]?.key ?? null);

    const close = () => {
        setDrill(null);
        setDismissed(value);
    };

    const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        own.current = event.currentTarget;
        if (event.nativeEvent.isComposing || composing) return;
        if (!shown) {
            // Backspace against a reference takes the whole of it.
            const { selectionStart, selectionEnd } = event.currentTarget;
            if (event.key !== "Backspace" || selectionStart !== selectionEnd) return;
            const span = spans.find((one) => one.end === selectionStart);
            if (!span) return;
            event.preventDefault();
            return place(removeToken(value, span.start, span.end), span.start);
        }
        const move = (by: number, wrap: boolean) => {
            event.preventDefault();
            setActive(step(options, highlight, by, wrap));
        };
        if (event.key === "ArrowDown") return move(1, true);
        if (event.key === "ArrowUp") return move(-1, true);
        if (event.key === "PageDown") return move(PAGE_STEP, false);
        if (event.key === "PageUp") return move(-PAGE_STEP, false);
        if (drill && (event.key === "ArrowLeft" || event.key === "Backspace") && query === "") {
            event.preventDefault();
            return setDrill(null);
        }
        if (event.key === "ArrowRight" && options[highlight]?.drills) {
            event.preventDefault();
            return options[highlight]!.run();
        }
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            return drill ? setDrill(null) : close();
        }
        const option = options[highlight];
        if (!option) return;
        if (event.key === "Tab" && !event.shiftKey) {
            event.preventDefault();
            (option.complete ?? option.run)();
        } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            option.run();
        }
    };

    const list: ReactNode = (
        <ComposerMenu
            open={shown}
            id={listId}
            label={kind === "at" ? t("menu.title") : t("slash.title")}
            query={query}
            options={options}
            statuses={statuses}
            order={order}
            active={highlight}
            back={drill ? { label: drill.name, onSelect: () => setDrill(null) } : null}
            onHover={setActive}
            onDismiss={close}
        />
    );

    const remove = (mention: Mention) => {
        const span = spans.find((one) => one.mention.label === mention.label);
        onMentions(mentions.filter((one) => one.label !== mention.label));
        if (span) place(removeToken(value, span.start, span.end), span.start);
    };

    const fields: ReactNode = (
        <>
            {asked ? (
                <ArgumentForm
                    key={asked.key}
                    title={asked.title}
                    args={asked.args}
                    onCancel={() => {
                        setAsked(null);
                        box()?.focus();
                    }}
                    onSubmit={(values) => {
                        const ref = asked.ref;
                        setAsked(null);
                        if (ref.kind === "prompt") {
                            return insert({ ...ref, args: values }, asked.name, asked.key);
                        }
                        if (ref.kind === "resource") {
                            const uri = expandTemplate(ref.uri, values);
                            return insert({ ...ref, uri }, asked.name, asked.key);
                        }
                    }}
                />
            ) : null}
            <MentionChips mentions={spans.map((span) => span.mention)} onRemove={remove} />
        </>
    );

    const track = (node: HTMLTextAreaElement) => {
        own.current = node;
        const position = node.selectionStart ?? node.value.length;
        setCaret((held) =>
            held.value === node.value && held.at === position
                ? held
                : { value: node.value, at: position }
        );
    };

    return {
        list,
        fields,
        /** The references still in the text, which is what is sent. */
        active: spans.map((span) => span.mention),
        marks: spans.map((span) => ({
            start: span.start,
            end: span.end,
            title: t(`menu.kinds.${span.mention.ref.kind}`)
        })),
        open: shown,
        textareaProps: {
            onKeyDown,
            onSelect: (event: { currentTarget: HTMLTextAreaElement }) => track(event.currentTarget),
            onCompositionStart: () => setComposing(true),
            onCompositionEnd: (event: { currentTarget: HTMLTextAreaElement }) => {
                setComposing(false);
                track(event.currentTarget);
            },
            // A combobox only while its list is up: the rest of the time it is
            // the message box, and a reader hears it as one.
            role: shown ? "combobox" : undefined,
            "aria-autocomplete": "list" as const,
            "aria-expanded": shown ? true : undefined,
            "aria-controls": shown ? listId : undefined,
            "aria-activedescendant":
                shown && highlight >= 0 ? suggestionOptionId(listId, highlight) : undefined
        }
    };
}
