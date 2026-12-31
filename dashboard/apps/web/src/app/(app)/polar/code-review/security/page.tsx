/** Security findings across the connected repositories, and each repository's
 *  scans. */

import { ScanList } from "./scan-list";
import { securityRepos } from "./repos";
import { requireCodeReviewAccess } from "../access";
import { FindingsList } from "./findings-list";
import { latestScans } from "@/lib/code-review/security-scan";
import { findingTotals } from "@/lib/code-review/security-findings";

export const dynamic = "force-dynamic";

export default async function Page() {
    const { user, canManage } = await requireCodeReviewAccess();
    const repos = await securityRepos(user);
    const ids = repos.map((repo) => repo.id);
    const [totals, scans] = await Promise.all([findingTotals(ids), latestScans(ids)]);
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <ScanList repos={repos} scans={scans} canManage={canManage} />
            {/* With nothing to scan there is nothing to count or cut. */}
            {repos.length > 0 ? (
                <FindingsList
                    repos={repos.map(({ id, repoFullName }) => ({ id, repoFullName }))}
                    totals={totals}
                />
            ) : null}
        </div>
    );
}
