/** Files on this computer, opened and saved in place - nothing is uploaded. */

import { LocalOffice } from "./local-office";
import { requirePermission } from "@/lib/session";
import { Messages } from "@/components/i18n/messages";

export const dynamic = "force-dynamic";

export default async function OfficeLocalPage() {
    const user = await requirePermission("office.use");
    return (
        <Messages namespaces={["driveViewer"]}>
            <LocalOffice owner={user.id} />
        </Messages>
    );
}
