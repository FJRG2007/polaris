/**
 * A tab in a browser window of its own. The address carries what it shows; the
 * new window says it has it, and the window it came from closes its tab then,
 * so a window that never opened takes nothing with it. Nothing about it is
 * stored.
 */

import * as bench from "./layout";

const CHANNEL = "polar-pop-out";

export function popOutUrl(tab: bench.Tab, title: string): string {
    const query = new URLSearchParams({
        pop: JSON.stringify(tab.target),
        from: tab.id,
        title: title.slice(0, 200)
    });
    return `/polar?${query}`;
}

/** What the address asked for, or null when it asks for the whole workbench. */
export function popOutLayout(query: {
    pop?: string | string[];
    title?: string | string[];
}): bench.WorkbenchLayout | null {
    if (typeof query.pop !== "string" || query.pop.length > 4000) return null;
    let raw: unknown;
    try {
        raw = JSON.parse(query.pop);
    } catch {
        return null;
    }
    const target = bench.tabTargetSchema.safeParse(raw);
    if (!target.success || target.data.kind === "new") return null;
    const title = typeof query.title === "string" ? query.title.slice(0, 200) : undefined;
    return bench.openTab(bench.emptyLayout(), target.data, { title });
}

/** Said by the new window once it shows the tab. */
export function announcePopped(userId: string, tabId: string): void {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage({ userId, tabId });
    channel.close();
}

/** Told when a tab of this person's is showing elsewhere. */
export function onPopped(userId: string, popped: (tabId: string) => void): () => void {
    if (typeof BroadcastChannel === "undefined") return () => undefined;
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = ({ data }: MessageEvent<{ userId?: unknown; tabId?: unknown }>) => {
        if (data?.userId === userId && typeof data.tabId === "string") popped(data.tabId);
    };
    return () => channel.close();
}
