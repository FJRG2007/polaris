"use client";

/** Where the links of a session's terminal lead: its own preview and its own
 *  files, never the reader's machine. */

import { useMemo } from "react";
import { askPreviewPort } from "@/lib/polar/preview-port";
import type { TabTarget } from "@/lib/polar/workbench/layout";
import * as drafts from "@/lib/polar/workbench/file-drafts";
import * as polls from "@/components/agents/sessions/sessions-polls";
import type { TerminalLinks } from "@/app/(app)/apps/deploy/terminal-view";

type Open = (target: TabTarget, options?: { beside?: boolean }) => void;

/** With no tabs to put it in, the preview opens in a browser tab. The tab is
 *  made during the click, or the browser would block it. */
function previewInTab(sessionId: string, port: number, path: string): void {
    const tab = window.open("", "_blank");
    if (!tab) return;
    tab.opener = null;
    polls
        .sessionPreview(sessionId)
        .then((result) => {
            const answer = result?.answer;
            if (answer?.kind !== "ports") return tab.close();
            tab.location.replace(`${window.location.origin}${answer.base}/${port}/${path}`);
        })
        .catch(() => tab.close());
}

/** `open` is the workbench's; without it there are no file tabs to offer. */
export function useSessionTerminalLinks(sessionId: string, open?: Open): TerminalLinks {
    return useMemo(
        () => ({
            local: (port, path) => {
                if (!open) return previewInTab(sessionId, port, path);
                askPreviewPort(sessionId, port, path);
                open({ kind: "view", view: "preview", sessionId }, { beside: true });
            },
            file: open
                ? (path, line) => {
                      drafts.goToLine(drafts.fileKey(sessionId, path), line);
                      open({ kind: "file", sessionId, path }, { beside: true });
                  }
                : undefined
        }),
        [sessionId, open]
    );
}
