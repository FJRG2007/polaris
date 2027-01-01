"use client";

/** Giving the game up, asked about before it is done. */

import { Flag } from "lucide-react";
import { Button } from "@polaris/ui";
import { useArcadeT } from "../i18n";
import { hostUi } from "@polaris/app-host/client";

function Ask({ onResign }: { onResign: () => void }) {
    const t = useArcadeT();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const ask = async () => {
        const sure = await confirm({
            title: t("party.resign.title"),
            description: t("party.resign.body"),
            confirmLabel: t("party.resign.action"),
            danger: true
        });
        if (sure) onResign();
    };
    return (
        <>
            <Button variant="ghost" size="sm" data-resign onClick={() => void ask()}>
                <Flag className="h-4 w-4" aria-hidden />
                {t("party.resign.action")}
            </Button>
            {confirmNode}
        </>
    );
}

export function ResignButton(props: { onResign: () => void }) {
    // A host with no dialog of its own offers no way to give up by a slip
    return hostUi.confirmDialog ? <Ask {...props} /> : null;
}
