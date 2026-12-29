import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { reviewRepoNames } from "@/lib/code-review/pull-requests";
import { homePathForUser, requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { listBoards } from "@/lib/review-boards/store";
import { Messages } from "@/components/i18n/messages";
import { BoardsList } from "@/components/polar/reviews/boards-list";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("reviews.title") };
}

export default async function ReviewsPage() {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) redirect(await homePathForUser(user));
    const [page, repos] = await Promise.all([
        listBoards(user.id),
        reviewRepoNames(user.id, await polarShelfOrg(user))
    ]);
    return (
        <Messages namespaces={["polar", "components", "chat"]}>
            <BoardsList initial={page.boards} next={page.next} repositories={repos.map((r) => r.repoFullName)} />
        </Messages>
    );
}
