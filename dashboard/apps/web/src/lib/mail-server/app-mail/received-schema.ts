/** What the list of received emails takes. */

import { z } from "zod";

export const receivedQuery = z.object({
    after: z.string().uuid().optional().describe("Only the ones that arrived after this id"),
    limit: z.coerce.number().int().min(1).max(100).default(50)
});
