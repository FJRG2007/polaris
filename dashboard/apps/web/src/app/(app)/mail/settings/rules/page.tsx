/**
 * Filters: what happens to a message before anybody looks at it.
 *
 * One table, in the order they run: the organizations' filters, then the
 * reader's own, each applying to all of its owner's mailboxes or to a chosen
 * set. Each filter is an automation, edited in the same editor as Places'.
 *
 * The frame paints at once; only the table waits for the filters, behind a
 * skeleton shaped like it.
 */

import { Suspense } from "react";
import { Skeleton } from "@polaris/ui";
import { RulesView } from "./rules-view";
import { forwardTargets } from "@/lib/mailbox/rules";
import { requirePermission } from "@/lib/session";
import { NoMailboxes } from "../empty-accounts";
import { listFolders } from "@/lib/mailbox/views";
import { listLabels } from "@/lib/mailbox/labels";
import { EVERY_SHELF } from "@/lib/mailbox/shelf";
import { listAccountViews } from "@/lib/mailbox/accounts";
import { listMailFilters, listSharedMailFilters } from "@/lib/mailbox/filters";

export const dynamic = "force-dynamic";

export default async function MailRulesPage() {
    const user = await requirePermission("mail.use");
    return (
        <Suspense fallback={<FiltersSkeleton />}>
            <Filters user={{ id: user.id, isAdmin: user.isAdmin }} />
        </Suspense>
    );
}

async function Filters({ user }: { user: { id: string; isAdmin: boolean } }) {
    // Every mailbox of theirs, whatever shelf it is on: a filter can apply to
    // all of them.
    const accounts = await listAccountViews(user.id, EVERY_SHELF);
    if (accounts.length === 0) return <NoMailboxes what="rules" />;

    // The filters, the folders and labels they point at, and what was shared
    // with this person - in one round.
    const [folders, labels, page, shared, targets] = await Promise.all([
        listFolders(user.id, EVERY_SHELF),
        listLabels(user.id),
        listMailFilters(user),
        listSharedMailFilters(user.id),
        forwardTargets(user.id)
    ]);

    return (
        <RulesView
            mailboxes={accounts.map((account) => ({
                id: account.id,
                address: account.address,
                label: account.label
            }))}
            folders={folders}
            labels={labels}
            filters={page.filters}
            orgs={page.orgs}
            more={page.more ?? false}
            shared={shared}
            forwardTargets={targets}
        />
    );
}

/** The table's shape while the filters load: the toolbar and a few rows. */
function FiltersSkeleton() {
    return (
        <div className="flex min-w-0 flex-col gap-3" aria-busy="true">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1.5">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-72 max-w-full" />
                </div>
                <Skeleton className="h-8 w-28" />
            </div>
            <Skeleton className="h-8 w-full" />
            <div className="overflow-hidden rounded-lg border border-border">
                {Array.from({ length: 4 }, (_, index) => (
                    <div key={index} className="flex items-start gap-3 border-t border-border px-3 py-3 first:border-t-0">
                        <Skeleton className="size-4 shrink-0" />
                        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <Skeleton className="h-3.5 w-40 max-w-full" />
                            <Skeleton className="h-3 w-full" />
                        </div>
                        <Skeleton className="h-5 w-9 shrink-0" />
                    </div>
                ))}
            </div>
        </div>
    );
}
