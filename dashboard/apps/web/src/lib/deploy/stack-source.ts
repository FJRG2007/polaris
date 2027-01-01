/** Where a set of services is described: a Compose file in a repository, or its text. */

import { z } from "zod";
import { MAX_STACK_BYTES } from "@/lib/deploy/stack-file";

export const stackSourceSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("repository"),
        url: z.string().trim().max(500),
        /** What kind of server it is on; absent is GitHub. */
        host: z.enum(["gitlab", "gitea", "bitbucket"]).optional(),
        branch: z.string().trim().min(1).max(255),
        /** The file in it; absent takes the one closest to the top. */
        path: z.string().trim().max(1024).optional()
    }),
    z.object({ kind: z.literal("text"), text: z.string().max(MAX_STACK_BYTES) })
]);

export type StackSource = z.infer<typeof stackSourceSchema>;
