/**
 * The other addresses a mailbox may send from.
 *
 * An alias, a shared team address, a second domain on the same account. What is
 * actually allowed is the mail server's decision and it says so by refusing the
 * message, so nothing here claims to have verified anything.
 */

import { requirePermission } from "@/lib/session";
import { NoMailboxes } from "../empty-accounts";
import { IdentitiesView } from "./identities-view";
import { listIdentitiesByAccount } from "@/lib/mailbox/labels";
import { listAccountViews } from "@/lib/mailbox/accounts";
import { mailShelfFor } from "@/lib/mailbox/shelf";

export const dynamic = "force-dynamic";

export default async function MailIdentitiesPage() {
    const user = await requirePermission("mail.use");
    const accounts = await listAccountViews(user.id, await mailShelfFor(user.id));
    if (accounts.length === 0) return <NoMailboxes what="identities" />;

    const identities = await listIdentitiesByAccount(
        user.id,
        accounts.map((account) => account.id)
    );
    return <IdentitiesView accounts={accounts} identities={identities} />;
}
