/** The open pull requests of the connected repositories. The list itself is
 *  read by the screen, so the page draws before GitHub answers. */

import { PullsList } from "./pulls-list";
import { requireCodeReviewAccess } from "../access";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { reviewRepoNames } from "@/lib/code-review/pull-requests";

export const dynamic = "force-dynamic";

export default async function Page() {
    const { user, canManage } = await requireCodeReviewAccess();
    const repos = await reviewRepoNames(user.id, await polarShelfOrg(user));
    return <PullsList repos={repos} canManage={canManage} />;
}
