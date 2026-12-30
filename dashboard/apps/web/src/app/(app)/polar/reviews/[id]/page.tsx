import type { Metadata } from "next";
import { z } from "zod";
import { notFound, redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { homePathForUser, requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { readBoard } from "@/lib/review-boards/store";
import { Messages } from "@/components/i18n/messages";
import { BoardScreen } from "@/components/polar/reviews/board-screen";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("polar");
    return { title: t("reviews.title") };
}

export default async function ReviewBoardPage({ params }: { params: Promise<{ id: string }> }) {
    const id = z.string().uuid().safeParse((await params).id);
    if (!id.success) notFound();
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) redirect(await homePathForUser(user));
    const board = await readBoard(user.id, id.data);
    if (!board) notFound();
    return (
        <Messages namespaces={["polar", "components", "chat"]}>
            <BoardScreen key={board.id} initial={board} />
        </Messages>
    );
}
