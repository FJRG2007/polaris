"use client";

/**
 * What can be done to a row on a phone: the same items as the desktop's right
 * click, plus snooze and set aside. What can be taken back offers Undo.
 */

import * as ui from "@polaris/ui";
import dynamic from "next/dynamic";
import { setMark, useMarks } from "./use-marks";
import { useState, type FormEvent } from "react";
import { markOf } from "@/lib/polar/phone/marks";
import { copyText } from "@/lib/context-menu/editing";
import type { RowHandlers } from "@/components/polar/phone/row";
import { snoozeAt, type FeedItem } from "@/lib/polar/phone/feed";
import type { PolarCodeHistory } from "@/components/polar/polar-code";
import { PhoneSheet, SheetItem } from "@/components/polar/phone/sheet";
import type { PolarSidebar } from "@/components/polar/use-polar-sidebar";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    AlarmClock,
    Archive,
    Copy,
    EyeOff,
    GitPullRequest,
    Mail,
    MailOpen,
    Pencil,
    Pin,
    PinOff,
    Share2,
    Square,
    SquareArrowOutUpRight,
    Trash2,
    Undo2
} from "lucide-react";

const ShareDialog = dynamic(
    () => import("@/components/access/share-dialog").then((module) => module.ShareDialog),
    { ssr: false }
);

/** The hours and days the wheel offers. */
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const DAYS = Array.from({ length: 30 }, (_, day) => day);
const MORNING = 9;
const EVENING = 18;

export function usePhoneActions({
    history,
    sidebar,
    canManage,
    refreshCode,
    open
}: {
    history: PolarCodeHistory;
    sidebar: PolarSidebar;
    canManage: boolean;
    refreshCode: () => void;
    open: (item: FeedItem) => void;
}) {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const marks = useMarks();
    const [menu, setMenu] = useState<FeedItem | null>(null);
    const [snoozing, setSnoozing] = useState<FeedItem | null>(null);
    const [renaming, setRenaming] = useState<FeedItem | null>(null);
    const [deleting, setDeleting] = useState<FeedItem | null>(null);
    const [sharing, setSharing] = useState<FeedItem | null>(null);

    const failed = () => toast.show({ title: t("history.actionFailed") });
    const undoable = (title: string, undo: () => Promise<boolean>) =>
        toast.show({
            key: "polar.undo",
            title,
            actions: [
                {
                    label: t("phone.undo"),
                    icon: <Undo2 className="size-4" />,
                    run: async () => ((await undo()) ? null : t("history.actionFailed"))
                }
            ]
        });

    const titleOf = (item: FeedItem) =>
        item.title || t(item.kind === "chat" ? "bench.chat" : "board.untitled");

    const read = (item: FeedItem) => {
        const unread = item.unread || item.woke;
        void setMark(item.kind, item.id, unread ? { unread: false, snoozedUntil: null } : { unread: true }).then(
            (ok) => ok || failed()
        );
    };
    const pin = (item: FeedItem) => {
        if (item.kind === "chat") return void sidebar.setPinned(item.id, !item.pinned);
        void history.act(item.pinned ? "unpin" : "pin", [item.id]).then((ok) => ok || failed());
    };
    const archive = (item: FeedItem) => {
        const done = item.kind === "chat" ? sidebar.setArchived(item.id, true) : history.act("archive", [item.id]);
        void done.then((ok) => {
            if (!ok) return failed();
            undoable(t("phone.archived"), async () => {
                if (item.kind === "chat") return sidebar.setArchived(item.id, false);
                const response = await fetch("/api/polar/code/archive", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ sessionId: item.id, action: "unarchive" })
                }).catch(() => null);
                const body = (await response?.json().catch(() => null)) as { value?: { ok?: boolean } } | null;
                refreshCode();
                return Boolean(response?.ok && body?.value?.ok);
            });
        });
    };
    const putAway = (item: FeedItem, change: { snoozedUntil?: string | null; asideAt?: string | null }, said: string) => {
        const before = markOf(marks, item.kind, item.id);
        void setMark(item.kind, item.id, change).then((ok) => {
            if (!ok) return failed();
            undoable(said, () => setMark(item.kind, item.id, before));
        });
    };
    const bringBack = (item: FeedItem) =>
        void setMark(item.kind, item.id, { snoozedUntil: null, asideAt: null }).then((ok) => ok || failed());
    const stop = (item: FeedItem) =>
        void history.stop(item.id).then((ok) => ok || toast.show({ title: t("bench.stopFailed") }));

    const handlers: RowHandlers = { open, more: setMenu, read, pin, archive };

    const row = menu?.kind === "session" ? history.rows?.find((each) => each.id === menu.id) : undefined;
    const choose = (run: (item: FeedItem) => void) => () => {
        const item = menu!;
        setMenu(null);
        run(item);
    };
    const away = menu ? menu.aside || menu.snoozedUntil !== null : false;

    const overlays = (
        <>
            <PhoneSheet open={menu !== null} onClose={() => setMenu(null)} title={menu ? titleOf(menu) : ""}>
                {menu ? (
                    <>
                        <SheetItem icon={<SquareArrowOutUpRight />} label={t("phone.open")} onClick={choose(open)} />
                        {menu.kind === "chat" || canManage ? (
                            <SheetItem icon={<Pencil />} label={t("history.rename")} onClick={choose(setRenaming)} />
                        ) : null}
                        <SheetItem
                            icon={menu.pinned ? <PinOff /> : <Pin />}
                            label={t(menu.pinned ? "history.unpin" : "history.pin")}
                            onClick={choose(pin)}
                        />
                        <SheetItem
                            icon={menu.unread || menu.woke ? <MailOpen /> : <Mail />}
                            label={t(menu.unread || menu.woke ? "bench.markRead" : "bench.markUnread")}
                            onClick={choose(read)}
                        />
                        {away ? (
                            <SheetItem icon={<Undo2 />} label={t("phone.bringBack")} onClick={choose(bringBack)} />
                        ) : (
                            <>
                                <SheetItem icon={<AlarmClock />} label={t("phone.snooze.title")} onClick={choose(setSnoozing)} />
                                <SheetItem
                                    icon={<EyeOff />}
                                    label={t("phone.setAside")}
                                    onClick={choose((item) =>
                                        putAway(item, { asideAt: new Date().toISOString() }, t("phone.setAsideDone"))
                                    )}
                                />
                            </>
                        )}
                        {menu.kind === "session" ? (
                            <SheetItem icon={<Share2 />} label={t("history.share")} onClick={choose(setSharing)} />
                        ) : null}
                        {row?.pull ? (
                            <SheetItem
                                icon={<GitPullRequest />}
                                label={t("bench.openPull")}
                                onClick={choose(() => window.open(row.pull!.url, "_blank", "noreferrer"))}
                            />
                        ) : null}
                        {row?.branch ? (
                            <SheetItem
                                icon={<Copy />}
                                label={t("bench.copyBranch")}
                                onClick={choose(
                                    () =>
                                        void copyText(row.branch).then((copied) => {
                                            if (copied) toast.show({ title: t("bench.branchCopied") });
                                        })
                                )}
                            />
                        ) : null}
                        {menu.kind === "session" && menu.live && canManage ? (
                            <SheetItem icon={<Square />} label={t("bench.stop")} onClick={choose(stop)} />
                        ) : null}
                        {menu.kind === "session" && menu.live ? null : (
                            <SheetItem icon={<Archive />} label={t("history.archive")} onClick={choose(archive)} />
                        )}
                        {menu.kind === "chat" || canManage || !menu.live ? (
                            <SheetItem
                                danger
                                icon={<Trash2 />}
                                label={t(menu.kind === "session" && menu.live ? "code.deleteLive" : "history.delete")}
                                onClick={choose(setDeleting)}
                            />
                        ) : null}
                    </>
                ) : null}
            </PhoneSheet>
            {snoozing ? (
                <SnoozeSheet
                    title={titleOf(snoozing)}
                    onClose={() => setSnoozing(null)}
                    onPick={(until) => {
                        setSnoozing(null);
                        putAway(snoozing, { snoozedUntil: until.toISOString() }, t("phone.snooze.done"));
                    }}
                />
            ) : null}
            {renaming ? (
                <RenameSheet
                    title={renaming.title}
                    onClose={() => setRenaming(null)}
                    onSave={(title) => {
                        setRenaming(null);
                        if (renaming.kind === "chat") return void sidebar.rename(renaming.id, title);
                        void history.rename(renaming.id, title).then((ok) => {
                            if (!ok) toast.show({ title: t("history.renameFailed") });
                        });
                    }}
                />
            ) : null}
            {deleting ? (
                <ui.ConfirmDeleteDialog
                    open
                    onOpenChange={(next) => (next ? undefined : setDeleting(null))}
                    name={titleOf(deleting)}
                    requireTyping={false}
                    kind={t(deleting.kind === "chat" ? "history.kind" : "code.session")}
                    title={t(deleting.kind === "chat" ? "history.deleteTitle" : "code.deleteTitle")}
                    question={t(
                        deleting.kind === "chat"
                            ? "history.deleteQuestion"
                            : deleting.live
                              ? "code.deleteLiveQuestion"
                              : "code.deleteQuestion",
                        { title: titleOf(deleting) }
                    )}
                    confirmLabel={t("history.deleteConfirm")}
                    onConfirm={() => {
                        const item = deleting;
                        setDeleting(null);
                        if (item.kind === "chat") return void sidebar.remove(item.id);
                        void history.remove(item.id).then((ok) => {
                            if (!ok) toast.show({ title: t("code.deleteFailed") });
                        });
                    }}
                />
            ) : null}
            {sharing ? (
                <ShareDialog
                    open
                    onOpenChange={(next) => (next ? undefined : setSharing(null))}
                    subject="agents.session"
                    subjectId={sharing.id}
                    name={titleOf(sharing)}
                />
            ) : null}
        </>
    );

    return { handlers, overlays, titleOf };
}

/** Quick choices, then two columns to scroll: the day and the hour. */
function SnoozeSheet({
    title,
    onClose,
    onPick
}: {
    title: string;
    onClose: () => void;
    onPick: (until: Date) => void;
}) {
    const t = useTranslations("polar");
    const format = useDisplayFormat();
    const weekday = new Intl.DateTimeFormat(format.numberLocale, { weekday: "short" });
    const [now] = useState(() => new Date());
    const [day, setDay] = useState(1);
    const [hour, setHour] = useState(MORNING);
    const until = snoozeAt(now, day, hour);
    const late = until.getTime() <= now.getTime();
    const monday = ((8 - now.getDay()) % 7) || 7;
    const quick = [
        { label: t("phone.snooze.hour"), at: new Date(now.getTime() + 3_600_000) },
        { label: t("phone.snooze.evening"), at: snoozeAt(now, 0, EVENING) },
        { label: t("phone.snooze.tomorrow"), at: snoozeAt(now, 1, MORNING) },
        { label: t("phone.snooze.week"), at: snoozeAt(now, monday, MORNING) }
    ].filter((choice) => choice.at.getTime() > now.getTime());
    const column = "h-40 snap-y snap-mandatory overflow-y-auto overscroll-contain rounded-xl bg-muted p-1";
    const cell = (on: boolean) =>
        ui.cn(
            "block min-h-10 w-full snap-start truncate rounded-lg px-3 text-center text-[0.9375rem] tabular-nums",
            on ? "bg-primary text-primary-foreground" : "text-foreground"
        );
    return (
        <PhoneSheet open onClose={onClose} title={title}>
            {quick.map((choice) => (
                <SheetItem
                    key={choice.label}
                    icon={<AlarmClock />}
                    label={choice.label}
                    detail={`${weekday.format(choice.at)} ${format.time(choice.at)}`}
                    onClick={() => onPick(choice.at)}
                />
            ))}
            <div className="mt-2 grid grid-cols-[2fr_1fr] gap-2">
                <div role="listbox" aria-label={t("phone.snooze.day")} className={column}>
                    {DAYS.map((each) => (
                        <button
                            key={each}
                            type="button"
                            role="option"
                            aria-selected={day === each}
                            onClick={() => setDay(each)}
                            className={cell(day === each)}
                        >
                            {`${weekday.format(snoozeAt(now, each, 12))} ${format.date(snoozeAt(now, each, 12))}`}
                        </button>
                    ))}
                </div>
                <div role="listbox" aria-label={t("phone.snooze.time")} className={column}>
                    {HOURS.map((each) => (
                        <button
                            key={each}
                            type="button"
                            role="option"
                            aria-selected={hour === each}
                            ref={(node) => {
                                if (each === MORNING && node?.parentElement && !node.parentElement.scrollTop)
                                    node.parentElement.scrollTop = node.offsetTop - node.parentElement.offsetTop;
                            }}
                            onClick={() => setHour(each)}
                            className={cell(hour === each)}
                        >
                            {format.time(snoozeAt(now, 0, each))}
                        </button>
                    ))}
                </div>
            </div>
            <ui.Button className="mt-3 min-h-11 w-full" disabled={late} onClick={() => onPick(until)}>
                {t("phone.snooze.confirm")}
            </ui.Button>
        </PhoneSheet>
    );
}

function RenameSheet({
    title,
    onClose,
    onSave
}: {
    title: string;
    onClose: () => void;
    onSave: (title: string) => void;
}) {
    const t = useTranslations("polar");
    const [value, setValue] = useState(title);
    const save = (event: FormEvent) => {
        event.preventDefault();
        const next = value.trim();
        if (next && next !== title) onSave(next);
        else onClose();
    };
    return (
        <PhoneSheet open onClose={onClose} title={t("history.rename")}>
            <form onSubmit={save} className="space-y-3 p-1">
                <ui.Input
                    autoFocus
                    aria-label={t("history.rename")}
                    value={value}
                    maxLength={200}
                    onChange={(event) => setValue(event.target.value)}
                />
                <ui.Button type="submit" className="min-h-11 w-full" disabled={!value.trim()}>
                    {t("phone.save")}
                </ui.Button>
            </form>
        </PhoneSheet>
    );
}
