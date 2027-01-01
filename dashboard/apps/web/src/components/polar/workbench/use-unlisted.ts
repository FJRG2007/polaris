"use client";

/**
 * What a checkout's list of files leaves out, for the tree to show: ignored
 * files, which git does not list, and links to folders, which it lists as a
 * file. A folder of either kind is read when it is opened, one level at a time,
 * so a `node_modules` costs nothing until somebody looks in it.
 */

import * as checkout from "@/components/agents/sessions/checkout-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const bare = (path: string) => path.replace(/\/$/, "");
/** Whether a path is one of these, or is in one. */
function within(path: string, roots: ReadonlySet<string>): boolean {
    for (let at = path.length; at > 0; at = path.lastIndexOf("/", at - 1))
        if (roots.has(path.slice(0, at))) return true;
    return false;
}
const NOTHING = { ignored: [] as readonly string[], links: [] as readonly string[] };

export interface UnlistedFiles {
    readonly files: readonly string[];
    readonly folders: readonly string[];
    /** Links to a folder, by path. */
    readonly links: ReadonlySet<string>;
    /** Whether a path is ignored, or is in something that is. */
    readonly isIgnored: (path: string) => boolean;
    readonly reload: () => void;
}

export function useUnlisted(
    sessionId: string,
    live: boolean,
    /** Changes when the agent wrote something. */
    stamp: string,
    /** The folders open in the tree. */
    open: ReadonlySet<string>,
    onProblem: (why: checkout.StepProblem) => void
): UnlistedFiles {
    const [top, setTop] = useState(NOTHING);
    /** What each opened folder holds. */
    const [inside, setInside] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
    const [turn, setTurn] = useState(0);
    const asked = useRef(new Set<string>());
    const problem = useRef(onProblem);
    problem.current = onProblem;

    useEffect(() => {
        if (!live) return;
        const controller = new AbortController();
        checkout
            .unlisted(sessionId, "", controller.signal)
            .then((answer) => {
                if (!answer.ok) return;
                // Every open folder is read again with it.
                asked.current.clear();
                setTop({ ignored: answer.ignored, links: answer.links });
            })
            // The files git does list are all there without these.
            .catch(() => undefined);
        return () => controller.abort();
    }, [sessionId, live, stamp, turn]);

    const ignored = useMemo(() => new Set(top.ignored.map(bare)), [top]);
    const links = useMemo(() => new Set(top.links.map(bare)), [top]);

    useEffect(() => {
        for (const folder of open) {
            if (!live || asked.current.has(folder)) continue;
            if (!within(folder, ignored) && !within(folder, links)) continue;
            asked.current.add(folder);
            checkout
                .unlisted(sessionId, folder)
                .then((answer) => {
                    if (answer.ok) setInside((now) => new Map(now).set(folder, answer.ignored));
                    // One that went away since is not news.
                    else if (answer.problem !== "gone") problem.current(answer.problem);
                })
                .catch(() => {
                    asked.current.delete(folder);
                    problem.current("offline");
                });
        }
    }, [sessionId, live, open, ignored, links]);

    const reload = useCallback(() => setTurn((now) => now + 1), []);
    return useMemo(() => {
        const all = [...top.ignored, ...top.links];
        for (const [folder, entries] of inside)
            // A folder no longer ignored is in git's own list.
            if (all.some((each) => each.endsWith("/") && `${folder}/`.startsWith(each)))
                all.push(...entries);
        return {
            files: all.filter((path) => !path.endsWith("/")),
            folders: all.filter((path) => path.endsWith("/")).map(bare),
            links,
            isIgnored: (path) => within(path, ignored),
            reload
        };
    }, [top, inside, links, ignored, reload]);
}
