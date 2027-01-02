"use client";

import { RunWaiting } from "./run-view";
import { useParams } from "next/navigation";

export default function RunnerRunLoading() {
    const { owner, repo, runId } = useParams<{ owner: string; repo: string; runId: string }>();
    return <RunWaiting repo={`${decodeURIComponent(owner)}/${decodeURIComponent(repo)}`} runId={Number(runId)} />;
}
