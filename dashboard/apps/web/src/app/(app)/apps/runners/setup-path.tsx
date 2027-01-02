import { Keep } from "./kept";
import { readSetup } from "@/lib/runners/setup";
import { SetupKept, SetupList } from "./setup-list";
import { setupReads } from "@/lib/runners/screen-cache";

/** The way to a first job, shown until one has run. */
export async function SetupPath({ ownerId }: { ownerId: string }) {
    const steps = await setupReads.get(ownerId, () => readSetup(ownerId));
    if (steps === undefined) return <SetupKept />;
    return (
        <>
            <Keep name="setup" value={steps} />
            {steps ? <SetupList steps={steps} /> : null}
        </>
    );
}
