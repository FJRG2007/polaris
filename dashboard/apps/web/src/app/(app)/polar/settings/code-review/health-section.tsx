import { requireUser, sessionCan } from "@/lib/session";
import { readCodeReviewIssues } from "@/lib/code-review/health-service";
import { CodeReviewHealth } from "./health-notice";

/** What is wrong with code review, read behind the page so it never holds it up. */
export async function HealthSection() {
    const user = await requireUser();
    const [issues, canManage] = await Promise.all([
        readCodeReviewIssues(user).catch(() => []),
        sessionCan(user, "agents.manage")
    ]);
    return (
        <CodeReviewHealth
            issues={issues}
            canManage={canManage && !user.viewingAs}
            isAdmin={user.isAdmin && !user.viewingAs}
        />
    );
}
