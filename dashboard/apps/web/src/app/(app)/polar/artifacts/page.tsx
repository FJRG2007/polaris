/** Every picture and video this person made with Polar. */

import { redirect } from "next/navigation";
import { polarAccessFor } from "@/lib/polar/access";
import { Messages } from "@/components/i18n/messages";
import { homePathForUser, requireUser } from "@/lib/session";
import { MediaLibrary } from "@/components/polar/media/media-library";

export const dynamic = "force-dynamic";

export default async function MediaPage() {
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) redirect(await homePathForUser(user));
    return (
        <Messages namespaces={["polar"]}>
            <MediaLibrary />
        </Messages>
    );
}
