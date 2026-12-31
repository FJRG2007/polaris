"use client";

/** Change how much of its server a pool may take. */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SlidersHorizontal } from "lucide-react";
import { updateRunnerPoolAction } from "./actions";
import { runnerResourcesSchema } from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { RunnerPoolView } from "@/lib/runners/runner-service";
import { resourceDraft, ResourceFields, toResources } from "./resources-fields";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@polaris/ui";

export function ResourcesDialog({ pool }: { pool: RunnerPoolView }) {
    const t = useTranslations("runners");
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState(() => resourceDraft(pool.resources));
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const checked = runnerResourcesSchema.safeParse(toResources(draft));

    async function save() {
        if (!checked.success) return;
        setPending(true);
        setError(null);
        const result = await updateRunnerPoolAction({ id: pool.id, resources: checked.data });
        setPending(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        setOpen(false);
        router.refresh();
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (next) {
                    setDraft(resourceDraft(pool.resources));
                    setError(null);
                }
                setOpen(next);
            }}
        >
            <DialogTrigger asChild>
                <Button size="icon" variant="ghost" aria-label={t("resources.title")} title={t("resources.title")}>
                    <SlidersHorizontal className="size-4" />
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[85vh] max-w-md overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{pool.name}</DialogTitle>
                </DialogHeader>
                <ResourceFields draft={draft} onChange={setDraft} />
                {error ? <p className="text-sm text-danger">{error}</p> : null}
                <div className="flex justify-end">
                    <Button onClick={() => void save()} disabled={pending || !checked.success}>
                        {t("resources.save")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
