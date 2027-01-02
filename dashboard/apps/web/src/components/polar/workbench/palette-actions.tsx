/**
 * What the palette can do, beside what it can open. An action that cannot run
 * now stays listed and says why, so nobody looks for it in vain.
 */

import type { LucideIcon } from "lucide-react";
import type { PaletteAction } from "./palette";
import { ask } from "@/lib/polar/workbench/ui-requests";
import * as bench from "@/lib/polar/workbench/layout";
import type { ChangeLayout } from "@/lib/polar/workbench/layout-keeper";
import {
    Code2,
    Columns2,
    FolderTree,
    GitCompare,
    GitPullRequest,
    Globe,
    MessageCircleQuestion,
    MessageSquare,
    Monitor,
    Play,
    RotateCcw,
    Rows2,
    Search,
    SquareSplitHorizontal,
    SquareTerminal,
    X,
    Zap
} from "lucide-react";

const VIEWS = [
    ["terminal", SquareTerminal],
    ["files", FolderTree],
    ["changes", GitCompare],
    ["preview", Monitor],
    ["browser", Globe]
] as const;

export function paletteActions({
    t,
    layout,
    change,
    wide,
    codeOpen,
    session,
    focused,
    waiting,
    startNew,
    findInFiles,
    floatTerminal,
    openWaiting,
    ended,
    restart
}: {
    t: (key: string) => string;
    layout: bench.WorkbenchLayout;
    change: ChangeLayout;
    /** Whether the screen holds more than one pane. */
    wide: boolean;
    codeOpen: boolean;
    /** The task on screen. */
    session: string | null;
    /** The tab on screen. */
    focused: bench.Tab | null;
    waiting: number;
    startNew: (mode: "chat" | "code") => void;
    findInFiles: () => void;
    floatTerminal: () => void;
    openWaiting: () => void;
    /** Whether the task on screen has stopped. */
    ended: boolean;
    restart: (session: string) => void;
}): PaletteAction[] {
    const why = (reason: string) => t(`bench.palette.why.${reason}`);
    const action = (
        id: string,
        title: string,
        Icon: LucideIcon,
        run: () => void,
        blocked: string | null = null
    ): PaletteAction => ({
        action: id,
        title,
        icon: <Icon />,
        run,
        why: blocked === null ? undefined : why(blocked)
    });
    const split = (zone: "right" | "down") => () =>
        change((now) =>
            bench.splitWith(now, now.focused, zone, { target: { kind: "new", mode: "chat" } })
        );
    const noCode = codeOpen ? null : "code";
    const narrow = wide ? null : "narrow";
    return [
        action("newChat", t("bench.newChat"), MessageSquare, () => startNew("chat")),
        action("newTask", t("bench.newTask"), Code2, () => startNew("code"), noCode),
        action(
            "waiting",
            t("bench.palette.waiting"),
            MessageCircleQuestion,
            openWaiting,
            waiting > 0 ? null : "waiting"
        ),
        action("splitRight", t("bench.splitRight"), Columns2, split("right"), narrow),
        action("splitDown", t("bench.splitDown"), Rows2, split("down"), narrow),
        action(
            "equalize",
            t("bench.equalize"),
            SquareSplitHorizontal,
            () => change(bench.equalize),
            narrow ?? (layout.groups.length > 1 ? null : "onePane")
        ),
        action(
            "reopen",
            t("bench.reopen"),
            RotateCcw,
            () => change(bench.reopenClosed),
            layout.closed.length > 0 ? null : "nothingClosed"
        ),
        action(
            "close",
            t("bench.close"),
            X,
            () => focused && change((now) => bench.closeTabs(now, [focused.id])),
            focused ? null : "noTab"
        ),
        ...VIEWS.map(([view, Icon]) =>
            action(
                view,
                t(`code.pane.${view}`),
                Icon,
                () =>
                    session &&
                    change((now) =>
                        bench.openTab(now, { kind: "view", sessionId: session, view })
                    ),
                noCode ?? (session ? null : "noTask")
            )
        ),
        action(
            "float",
            t("bench.float.title"),
            SquareTerminal,
            floatTerminal,
            noCode ?? narrow ?? (session ? null : "noTask")
        ),
        action(
            "find",
            t("bench.palette.findInFiles"),
            Search,
            findInFiles,
            noCode ?? narrow ?? (session ? null : "noTask")
        ),
        action(
            "pull",
            t("bench.palette.openPull"),
            GitPullRequest,
            () => {
                if (!session) return;
                change((now) =>
                    bench.openTab(now, { kind: "view", sessionId: session, view: "changes" })
                );
                ask(`ship:${session}`);
            },
            noCode ?? (session ? null : "noTask")
        ),
        action(
            "savedCommand",
            t("bench.palette.addCommand"),
            Zap,
            () => ask("saved-command"),
            noCode ?? narrow ?? (session ? null : "noTask")
        ),
        action(
            "restart",
            t("bench.palette.restart"),
            Play,
            () => session && restart(session),
            noCode ?? (session ? (ended ? null : "running") : "noTask")
        )
    ];
}
