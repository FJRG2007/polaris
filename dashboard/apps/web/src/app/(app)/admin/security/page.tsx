/**
 * Management > Security: what this deployment demands of every account on it.
 *
 * Distinct from Account > Security, which is what one person demands of their own
 * account. The two do not overlap and neither can weaken the other: a person can
 * add protection here that the instance did not ask for, and cannot drop what it
 * did.
 *
 * Whether mail works is resolved on the server and handed down, because "accept
 * emailed codes" is a promise the deployment can only keep when it has a channel
 * to send from - and an administrator turning it on deserves to be told that now
 * rather than by a user who cannot finish signing in.
 */

import { PageHeader } from "@polaris/ui";
import { requireAdmin } from "@/lib/session";
import { ResponsibilityNote } from "../responsibility-note";
import { SecurityAdminLoader } from "./loader";
import { CodeIntegrityCard } from "./code-integrity-card";
import { SecondPersonCard } from "./second-person-card";
import { BreachResponseCard } from "./breach-response-card";
import { ServiceRulesCard } from "./service-rules-card";
import { getTranslations } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function AdminSecurityPage() {
    await requireAdmin();
    const t = await getTranslations("admin");

    return (
        // Narrow page, as Uploads: the column is centered in the content area,
        // header included, rather than left against the rail.
        <div className="mx-auto flex w-full max-w-2xl flex-col">
            <PageHeader title={t("security.title")} description={t("security.description")} />
            <ResponsibilityNote className="mb-4" />
            <div className="flex flex-col gap-4">
                <SecurityAdminLoader revision={Date.now()} />
                <SecondPersonCard revision={Date.now()} />
                <ServiceRulesCard revision={Date.now()} />
                <CodeIntegrityCard />
                <BreachResponseCard />
            </div>
        </div>
    );
}
