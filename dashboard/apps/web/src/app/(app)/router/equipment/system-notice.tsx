"use client";

/** What a System change said back, shown under the control that made it. */

import * as ui from "@polaris/ui";

export type Notice = { tone: "success" | "danger"; text: string } | null;

export function NoticeLine({ notice }: { notice: Notice }) {
    if (!notice) return null;
    return (
        <p
            role={notice.tone === "danger" ? "alert" : "status"}
            className={ui.cn("text-xs", notice.tone === "danger" ? "text-danger" : "text-success")}
        >
            {notice.text}
        </p>
    );
}
