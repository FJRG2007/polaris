/**
 * A repository's address that leads nowhere: it was removed, never connected,
 * or belongs to somebody else. It says so and goes back to the list, instead of
 * the framework's bare 404 with no way on.
 */

import Link from "next/link";
import { GitBranch } from "lucide-react";
import { Button, EmptyState } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";

export default async function RepoNotFound() {
    const t = await getTranslations("agents");
    return (
        <EmptyState
            icon={<GitBranch />}
            title={t("repoPage.missing.title")}
            description={t("repoPage.missing.body")}
            action={
                <Button asChild size="sm">
                    <Link href="/polar/code-review/repositories">{t("repoPage.back")}</Link>
                </Button>
            }
        />
    );
}
