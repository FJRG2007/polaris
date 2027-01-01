"use client";

/**
 * The tabs of a session's terminal across a reload: their layout and names are
 * kept in this browser, and which shells are still running is asked of the
 * session's machine once, when the terminal opens.
 */

import * as shellTabs from "@/components/polar/shell-tabs";
import { useCallback, useEffect, useRef, useState } from "react";

const storageKey = (sessionId: string) => `polaris.shellTabs.${sessionId}`;

interface Answer {
    readonly kept: boolean;
    readonly shells: readonly number[];
}

export function useKeptShells(sessionId: string, local: boolean) {
    const [tabs, setTabs] = useState<shellTabs.ShellTabs>(shellTabs.NO_SHELL_TABS);
    const [restored, setRestored] = useState(0);
    // Nothing is written over what was kept before it has been read.
    const ready = useRef(false);

    useEffect(() => {
        if (!local) return;
        const gone = new AbortController();
        void (async () => {
            const response = await fetch(`/api/agents/sessions/${sessionId}/shells`, {
                signal: gone.signal
            }).catch(() => null);
            const answer = response?.ok
                ? ((await response.json().catch(() => null)) as Answer | null)
                : null;
            // Unknown leaves what is stored for the next try.
            if (gone.signal.aborted || !answer) return;
            ready.current = true;
            if (!answer.kept) return;
            let saved = shellTabs.NO_SHELL_TABS;
            try {
                saved = shellTabs.readShellTabs(localStorage.getItem(storageKey(sessionId)));
            } catch {
                // Storage is off: the machine's list still brings the shells back.
            }
            const back = shellTabs.restoreShellTabs(saved, answer.shells);
            setRestored(back.shells.length);
            setTabs((now) => shellTabs.mergeShellTabs(back, now));
        })();
        return () => gone.abort();
    }, [sessionId, local]);

    useEffect(() => {
        if (!ready.current) return;
        try {
            localStorage.setItem(storageKey(sessionId), JSON.stringify(tabs));
        } catch {
            // Storage is off or full.
        }
    }, [sessionId, tabs]);

    /** A tab closed ends its shell for good. */
    const close = useCallback(
        (shell: number) => {
            setTabs((now) => shellTabs.closeShellTab(now, shell));
            void fetch(`/api/agents/sessions/${sessionId}/shells`, {
                method: "DELETE",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ shell })
            }).catch(() => undefined);
        },
        [sessionId]
    );

    const dismissRestored = useCallback(() => setRestored(0), []);
    return { tabs, setTabs, close, restored, dismissRestored };
}
