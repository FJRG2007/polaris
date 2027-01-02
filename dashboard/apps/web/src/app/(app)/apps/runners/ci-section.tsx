import { Keep } from "./kept";
import { CiCard, CiKept } from "./ci-card";
import type { RepoCiView } from "./repo-ci-list";
import { ciReads } from "@/lib/runners/screen-cache";
import { actionsHealth } from "@/lib/runners/actions-health";
import { listWorkflows, pickOutdated, readCiChoice, type CiRepo } from "@/lib/runners/ci-repos";

/** Where one repository's CI runs, asked of GitHub rather than assumed, so it
 *  streams in after the rest of its settings are on screen. */
export async function CiSection({ repo }: { repo: CiRepo }) {
    const facts = await ciReads.get(repo.key, async () => {
        const [{ choice, denied }, workflows, outdated] = await Promise.all([
            readCiChoice(repo),
            listWorkflows(repo),
            pickOutdated(repo)
        ]);
        const adopted = workflows?.filter((entry) => entry.plan.adopted).map((entry) => entry.file) ?? null;
        return { choice, denied, adopted, outdated };
    });
    if (!facts) return <CiKept repoKey={repo.key} />;
    const card: RepoCiView = {
        key: repo.key,
        up: repo.up,
        trouble: actionsHealth(repo.key).level !== "ok",
        mode: facts.choice?.mode ?? "github",
        workflowModes: facts.choice?.workflows ?? {},
        adopted: facts.adopted,
        denied: facts.denied,
        outdated: facts.outdated
    };
    return (
        <>
            <Keep name={`ci.${repo.key}`} value={card} />
            <CiCard repo={card} />
        </>
    );
}
