/**
 * Everybody this mailbox is refusing.
 *
 * Its own screen rather than a section of the filters, because "who am I
 * blocking" is a question people ask, and answering it by making somebody read
 * a list of rules is answering a different question.
 *
 * Only the first page of each mailbox is read here; the rest, and any search,
 * the screen asks for as it is used.
 */

import { BlockedView } from "./blocked-view";
import { requirePermission } from "@/lib/session";
import { listAccountViews } from "@/lib/mailbox/accounts";
import { mailShelfFor } from "@/lib/mailbox/shelf";
import { adoptFilterBlocks, listBlockedSenders } from "@/lib/mailbox/blocking";

export const dynamic = "force-dynamic";

export default async function MailBlockedPage() {
    const user = await requirePermission("mail.use");
    const accounts = await listAccountViews(user.id, await mailShelfFor(user.id));
    const firstPages = Object.fromEntries(
        await Promise.all(
            accounts.map(async (account) => {
                // Blocks saved as filters by an older Polaris move into the block
                // list first, so the page shows them and they stop counting
                // against the filter cap. A failure leaves them working as filters.
                await adoptFilterBlocks(user.id, account.id).catch((caught) =>
                    console.error("polaris: blocks saved as filters were not moved:", caught)
                );
                return [account.id, await listBlockedSenders(user.id, account.id)] as const;
            })
        )
    );
    return <BlockedView accounts={accounts} firstPages={firstPages} />;
}
