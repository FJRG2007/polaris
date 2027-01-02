"use client";

/**
 * Picking several conversations in the direct-message list, the way Mail picks
 * its rows: the face is the checkbox, Shift takes the run between two, and a bar
 * over the list acts on all of them.
 */

import * as actions from "./actions";
import * as core from "@polaris/core";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { forgetReadMark } from "@/lib/chat/read-marks";
import { runBetween } from "@/app/(app)/mail/mail-actions";
import type { ChatChannelView } from "@/lib/chat/chat-service";
import * as conversationList from "@/lib/chat/conversation-list";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { blockPeopleAction, changeDirectsAction } from "./direct-bulk-actions";
import {
    Ban,
    BellOff,
    BellRing,
    CheckCheck,
    Eye,
    EyeOff,
    Mail,
    Pin,
    PinOff,
    Trash2,
    X
} from "lucide-react";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

/** How a row is picked: wanted or not, and whether Shift asked for the run. */
export type PickRow = (channelId: string, wanted: boolean, run: boolean) => void;

type Change = (
    patches: Readonly<Record<string, Partial<ChatChannelView>>>,
    call: () => Promise<{ error?: string } | void>
) => Promise<string | null>;

/** The rows picked, always a subset of the rows drawn. */
export function useDirectSelection(rows: readonly ChatChannelView[]) {
    const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
    const anchor = useRef<string | null>(null);
    const order = useRef<readonly string[]>([]);
    order.current = rows.map((row) => row.id);
    // Kept for the life of the list: a row is drawn again only for its own change.
    const [pick] = useState<PickRow>(() => (channelId: string, wanted: boolean, run: boolean) => {
        const from = anchor.current;
        if (run && from) {
            const between = runBetween(order.current, from, channelId);
            setHeld((was) => new Set([...was, ...between]));
            return;
        }
        anchor.current = channelId;
        setHeld((was) => {
            const next = new Set(was);
            if (wanted) next.add(channelId);
            else next.delete(channelId);
            return next;
        });
    });
    return {
        picked: rows.filter((row) => held.has(row.id)),
        pick,
        all: () => setHeld(new Set(order.current)),
        clear: () => {
            anchor.current = null;
            setHeld(new Set());
        }
    };
}

/** The same fields on every row, for a change drawn before it is answered. */
function patched(
    rows: readonly ChatChannelView[],
    fields: Partial<ChatChannelView>
): Record<string, Partial<ChatChannelView>> {
    return Object.fromEntries(rows.map((row) => [row.id, fields]));
}

export function DirectSelectionBar({
    picked,
    total,
    open,
    blocked,
    change,
    onAll,
    onClear
}: {
    picked: readonly ChatChannelView[];
    total: number;
    /** The conversation on screen, left when it is one of the deleted. */
    open: string | null;
    blocked: ReadonlySet<string>;
    change: Change;
    onAll: () => void;
    onClear: () => void;
}) {
    const t = useTranslations("chat");
    const router = useRouter();
    const [asking, setAsking] = useState<"delete" | "block" | null>(null);
    const channelIds = picked.map((row) => row.id);
    const unread = picked.some((row) => row.unread > 0);
    const pinned = picked.every((row) => row.pinned);
    const muted = picked.every((row) => row.muted);
    const hidden = picked.every((row) => row.hidden);
    const groups = picked.filter((row) => row.kind === "group");
    const people = picked.flatMap((row) => {
        const person = row.kind === "dm" && row.others.length === 1 ? row.others[0] : undefined;
        return person && !blocked.has(person.id) ? [person] : [];
    });

    /** Drawn at once, and the rows let go of once the server took it. */
    async function apply(
        fields: Partial<ChatChannelView>,
        call: () => Promise<{ error?: string } | void>
    ): Promise<void> {
        if (!(await change(patched(picked, fields), call))) onClear();
    }

    const tools = [
        {
            label: unread ? t("channelMenu.markRead") : t("sidebar.markAsUnread"),
            icon: unread ? CheckCheck : Mail,
            run: () => {
                if (unread)
                    return apply({ unread: 0 }, () =>
                        actions.markChannelsReadAction({ channelIds })
                    );
                // What this tab read ahead must not hide the badges put back.
                for (const channelId of channelIds) forgetReadMark(channelId);
                return apply({ unread: 1 }, () =>
                    changeDirectsAction({ op: "unread", channelIds })
                );
            }
        },
        {
            label: pinned ? t("sidebar.unpin") : t("sidebar.pinToTheTop"),
            icon: pinned ? PinOff : Pin,
            run: () =>
                apply({ pinned: !pinned }, () =>
                    changeDirectsAction({ op: "pin", channelIds, on: !pinned })
                )
        },
        {
            label: muted ? t("directBulk.unmute") : t("directBulk.mute"),
            icon: muted ? BellRing : BellOff,
            run: () =>
                apply(conversationList.mutedFields(muted ? null : core.MUTE_FOREVER), () =>
                    changeDirectsAction({ op: "mute", channelIds, on: !muted })
                )
        },
        {
            label: hidden ? t("lock.unhide") : t("lock.hide"),
            icon: hidden ? Eye : EyeOff,
            run: () =>
                apply({ hidden: !hidden }, () =>
                    changeDirectsAction({ op: "hide", channelIds, on: !hidden })
                )
        }
    ];

    async function block(): Promise<void> {
        const userIds = people.map((person) => person.id);
        if (!(await change({}, () => blockPeopleAction({ userIds })))) onClear();
    }

    async function remove(leave: boolean): Promise<void> {
        const leaving = leave && groups.length > 0 ? { leaveIds: groups.map((row) => row.id) } : {};
        const gone = open !== null && channelIds.includes(open);
        const refusal = await change(patched(picked, { hidden: true, unread: 0 }), () =>
            changeDirectsAction({ op: "delete", channelIds, ...leaving })
        );
        if (refusal) return;
        onClear();
        if (gone) router.push("/chat");
    }

    return (
        <div
            role="toolbar"
            aria-label={t("directBulk.picked", { count: picked.length })}
            className="sticky top-0 z-20 mb-1 flex flex-col gap-1 rounded-lg border border-border bg-elevated p-1 shadow-sm"
        >
            <div className="flex min-w-0 items-center gap-1">
                <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0 max-md:size-11"
                    aria-label={t("directBulk.clear")}
                    title={t("directBulk.clear")}
                    onClick={onClear}
                >
                    <X className="size-4 shrink-0" aria-hidden />
                </Button>
                <span
                    role="status"
                    className="min-w-0 flex-1 truncate text-xs tabular-nums text-muted-foreground"
                    title={t("directBulk.picked", { count: picked.length })}
                >
                    {t("directBulk.picked", { count: picked.length })}
                </span>
                {picked.length < total ? (
                    <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 shrink-0 px-2 text-xs max-md:h-11"
                        onClick={onAll}
                    >
                        {t("directBulk.all")}
                    </Button>
                ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1">
                {tools.map(({ label, icon: Icon, run }) => (
                    <Button
                        key={label}
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0 max-md:size-11"
                        aria-label={label}
                        title={label}
                        onClick={() => void run()}
                    >
                        <Icon className="size-4 shrink-0" aria-hidden />
                    </Button>
                ))}
                <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0 text-danger max-md:size-11"
                    aria-label={t("sidebar.block")}
                    title={people.length > 0 ? t("sidebar.block") : t("directBulk.nobodyToBlock")}
                    disabled={people.length === 0}
                    onClick={() => setAsking("block")}
                >
                    <Ban className="size-4 shrink-0" aria-hidden />
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0 text-danger max-md:size-11"
                    aria-label={t("directBulk.delete")}
                    title={t("directBulk.delete")}
                    onClick={() => setAsking("delete")}
                >
                    <Trash2 className="size-4 shrink-0" aria-hidden />
                </Button>
            </div>
            <AskDialog
                open={asking === "block"}
                title={t("directBulk.blockTitle", { count: people.length })}
                body={people.map((person) => person.name).join(", ")}
                confirm={t("sidebar.block")}
                onClose={() => setAsking(null)}
                onConfirm={block}
            />
            <AskDialog
                open={asking === "delete"}
                title={t("directBulk.deleteTitle", { count: picked.length })}
                body={t("directBulk.deleteBody")}
                confirm={t("directBulk.delete")}
                option={
                    groups.length > 0
                        ? t("directBulk.leaveGroups", { count: groups.length })
                        : undefined
                }
                onClose={() => setAsking(null)}
                onConfirm={remove}
            />
        </div>
    );
}

/** One question before something the reader cannot take back from the bar. */
function AskDialog({
    open,
    title,
    body,
    confirm,
    option,
    onClose,
    onConfirm
}: {
    open: boolean;
    title: string;
    body: string;
    confirm: string;
    /** A box to tick beside the question, where there is one. */
    option?: string;
    onClose: () => void;
    onConfirm: (ticked: boolean) => Promise<void>;
}) {
    const t = useTranslations("chat");
    const [ticked, setTicked] = useState(false);
    useEffect(() => {
        if (open) setTicked(false);
    }, [open]);
    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription className="line-clamp-4 break-words">
                        {body}
                    </DialogDescription>
                </DialogHeader>
                {option ? (
                    <label className="flex cursor-pointer items-start gap-2 text-sm">
                        <Checkbox
                            checked={ticked}
                            className="mt-0.5"
                            onChange={(event) => setTicked(event.target.checked)}
                        />
                        <span className="min-w-0">{option}</span>
                    </label>
                ) : null}
                <DialogFooter>
                    <Button variant="ghost" size="sm" onClick={onClose}>
                        {t("directBulk.cancel")}
                    </Button>
                    <Button
                        variant="danger"
                        size="sm"
                        onClick={() => {
                            onClose();
                            void onConfirm(ticked);
                        }}
                    >
                        {confirm}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
