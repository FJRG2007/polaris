/** What the card over a Code task says, the same on its tab and on its row. */

import { agentCliById } from "@polaris/core";
import type { HoverDetails } from "./hover-info";
import type { PolarCodeRow } from "@/lib/polar/code";
import { Activity, Bot, FolderGit2, GitBranch, GitPullRequest } from "lucide-react";

export function sessionDetails(row: PolarCodeRow, title: string): HoverDetails {
    return {
        title,
        lines: [
            ...(row.repo ? [{ icon: <FolderGit2 />, text: row.repo }] : []),
            ...(row.branch ? [{ icon: <GitBranch />, text: row.branch, code: true }] : []),
            ...(row.cli
                ? [{ icon: <Bot />, text: agentCliById(row.cli)?.label ?? row.cli }]
                : []),
            ...(row.pull ? [{ icon: <GitPullRequest />, text: `#${row.pull.number}` }] : []),
            { icon: <Activity />, text: row.stateLabel }
        ]
    };
}
