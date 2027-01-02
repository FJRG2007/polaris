"use client";

import { RunView } from "./run-view";
import { useParams } from "next/navigation";

/** The run as this tab last read it, or its placeholder. */
export default function RunnerRunLoading() {
    const { owner, repo, runId } = useParams<{ owner: string; repo: string; runId: string }>();
    const key = `${decodeURIComponent(owner)}/${decodeURIComponent(repo)}`;
    return <RunView key={`${key}/${runId}`} repo={key} runId={Number(runId)} />;
}
