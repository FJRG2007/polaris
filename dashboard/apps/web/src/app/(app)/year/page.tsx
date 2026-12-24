/**
 * /year - the year in review. The page draws nothing of its own numbers: the
 * story asks for them once it is on screen, behind a skeleton.
 */

import { RecapStory } from "./recap-story";
import { requireUser } from "@/lib/session";
import { canSendRecap } from "@/lib/recap/sending";
import { Messages } from "@/components/i18n/messages";

export const dynamic = "force-dynamic";

export default async function YearPage({
    searchParams
}: {
    searchParams: Promise<{ year?: string }>;
}) {
    const user = await requireUser();
    const canSend = await canSendRecap(user);
    const asked = Number((await searchParams).year);
    return (
        <Messages namespaces={["year", "chat"]}>
            <RecapStory
                year={Number.isInteger(asked) && asked > 0 ? asked : null}
                canSend={canSend}
            />
        </Messages>
    );
}
