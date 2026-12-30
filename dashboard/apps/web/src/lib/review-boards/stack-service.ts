/**
 * An overview board and one child per pull request of a stack. Server-only.
 */

import { z } from "zod";
import { stackOf } from "./stack";
import { BoardInputError } from "./document";
import { githubRead } from "@/lib/code-review/pull-requests";
import { connectedRepository, pullSnapshot } from "./sources";
import { createBoard, editBoard, writeFiles, MAX_CHILDREN } from "./store";

const openSchema = z.array(
    z.object({
        number: z.number(),
        title: z.string(),
        base: z.object({ ref: z.string() }),
        head: z.object({ ref: z.string() })
    })
);

export async function createStack(userId: string, repository: string, number: number, byAgent: boolean) {
    const repo = await connectedRepository(userId, repository);
    const listed = openSchema.safeParse(await githubRead(repo, "/pulls?state=open&per_page=100"));
    if (!listed.success) throw new BoardInputError(`GitHub did not list the pull requests of ${repo}.`);
    const stack = stackOf(
        listed.data.map((p) => ({ number: p.number, title: p.title, base: p.base.ref, head: p.head.ref })),
        number
    ).slice(0, MAX_CHILDREN);
    if (!stack.length) throw new BoardInputError(`Pull request #${number} is not open in ${repo}.`);
    const overview = await createBoard(userId, { title: `${repo} #${stack[0]!.number}`, kind: "plan" }, byAgent);
    const children: { id: string; number: number }[] = [];
    for (const pull of stack) {
        const child = await createBoard(
            userId,
            { title: `#${pull.number} ${pull.title}`, kind: "review", parentId: overview.id },
            byAgent
        );
        await writeFiles(userId, child.id, await pullSnapshot(userId, repo, pull.number), { replace: true, byAgent });
        children.push({ id: child.id, number: pull.number });
    }
    await editBoard(
        userId,
        overview.id,
        [
            {
                op: "insert",
                block: {
                    type: "markdown",
                    markdown: stack
                        .map((pull, i) => `${i + 1}. [#${pull.number} ${pull.title.replace(/[[\]]/g, "")}](whiteboard:board/${children[i]!.id})`)
                        .join("\n")
                }
            }
        ],
        byAgent
    );
    return { id: overview.id, children };
}
