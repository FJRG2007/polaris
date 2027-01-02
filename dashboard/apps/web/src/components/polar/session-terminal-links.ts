"use client";

/** Where the links of a session's terminal lead: its own preview and its own
 *  files, never the reader's machine. */

import * as ui from "@polaris/ui";
import { useMemo, useRef } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { refusalOf, storedIds, UPLOAD_ERRORS, uploadFile } from "@/components/polar/polar-uploads";
import { askPreviewPort } from "@/lib/polar/preview-port";
import type { TabTarget } from "@/lib/polar/workbench/layout";
import { ask } from "@/lib/polar/workbench/ui-requests";
import * as drafts from "@/lib/polar/workbench/file-drafts";
import * as polls from "@/components/agents/sessions/sessions-polls";
import type { TerminalLinks } from "@/app/(app)/apps/deploy/terminal-view";
import { forkSessionAction } from "@/components/agents/sessions/actions";

/** The most files one drop carries (`/api/polar/code/drop`). */
const DROP_MOST = 10;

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
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const forking = useRef(false);
    return useMemo(
        () => ({
            id: sessionId,
            fork: open
                ? () => {
                      if (forking.current) return;
                      forking.current = true;
                      void forkSessionAction(sessionId, undefined, { carry: "fork" })
                          .catch(() => ({ id: undefined, error: undefined }))
                          .then((answer) => {
                              forking.current = false;
                              if (answer.id) open({ kind: "session", sessionId: answer.id });
                              else toast.show({ title: answer.error ?? t("bench.forkFailed") });
                          });
                  }
                : undefined,
            commands: open ? () => ask("saved-command") : undefined,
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
                : undefined,
            upload: async (files) => {
                const refused = (title: string) => {
                    toast.show({ title });
                    return "";
                };
                if (files.length > DROP_MOST)
                    return refused(t("bench.drop.tooMany", { most: DROP_MOST }));
                const ids: string[] = [];
                for (const file of files) {
                    const sent = refusalOf(file) ?? (await uploadFile(file, () => undefined));
                    if (typeof sent === "string") {
                        const known = UPLOAD_ERRORS.find((error) => error === sent);
                        return refused(
                            t(`files.errors.${known ?? "upload_failed"}`, { name: file.name, most: 10 })
                        );
                    }
                    ids.push(...storedIds([sent]));
                }
                const answer = await fetch("/api/polar/code/drop", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ sessionId, attachments: ids })
                })
                    .then((response) => response.json())
                    .then((body: { value?: { paths?: string[]; error?: string } }) => body.value)
                    .catch(() => undefined);
                if (!answer?.paths) return refused(answer?.error ?? t("bench.drop.failed"));
                return answer.paths.map((path) => `${path} `).join("");
            }
        }),
        [sessionId, open, t, toast]
    );
}
