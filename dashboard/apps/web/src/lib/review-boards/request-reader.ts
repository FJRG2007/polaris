/**
 * The blocks a request may read: a signed-in reader of the board, or whoever
 * holds a live link to it (`?k=`). Server-only.
 */

import { apiUser } from "@/lib/api-session";
import { linkReachPaid } from "@/lib/access/grants";
import { polarAccessFor } from "@/lib/polar/access";
import { boardBlocks, boardVersion, linkCovers, mayRead } from "./store";

export async function requestMayRead(request: Request, boardId: string): Promise<boolean> {
    const token = new URL(request.url).searchParams.get("k");
    if (token) {
        const reached = await linkReachPaid(token.slice(0, 200));
        return (
            reached?.standing === "live" &&
            reached.subjectType === "polar.board" &&
            (await linkCovers(reached.subjectId, boardId))
        );
    }
    const user = await apiUser();
    if (user instanceof Response || !(await polarAccessFor(user.id)).use) return false;
    return mayRead(user.id, boardId);
}

export { boardBlocks, boardVersion };
