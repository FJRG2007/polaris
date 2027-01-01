"use client";

/** The watches added, and the button the phone app adds its own watch with. */

import { useEffect, useState } from "react";
import { Watch } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { Button, cn, settingType } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { WatchRow } from "@/lib/polar/wrist/devices";
import { addPairedWatchAction, removeWatchAction } from "./actions";

interface PhoneWithWatch {
    /** "Apple Watch" or "Wear OS watch"; empty when none is beside the phone. */
    watchName(): string;
    pairWatch(code: string): void;
}

export function WatchList({ initial }: { initial: WatchRow[] }) {
    const t = useTranslations("account");
    const [watches, setWatches] = useState(initial);
    const [phone, setPhone] = useState<{ bridge: PhoneWithWatch; name: string } | null>(null);
    const [busy, setBusy] = useState("");
    const [sent, setSent] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        const bridge = (window as unknown as { polarisMobile?: Partial<PhoneWithWatch> }).polarisMobile;
        if (!bridge?.watchName || !bridge.pairWatch) return;
        const name = bridge.watchName();
        if (name) setPhone({ bridge: bridge as PhoneWithWatch, name });
    }, []);

    const add = async (): Promise<void> => {
        if (!phone) return;
        setBusy("add");
        setError("");
        const result = await runAction(() => addPairedWatchAction(phone.name), setError);
        setBusy("");
        if (result?.error) setError(result.error);
        if (!result?.code) return;
        phone.bridge.pairWatch(result.code);
        setSent(true);
    };

    const remove = async (id: string): Promise<void> => {
        setBusy(id);
        setError("");
        const result = await runAction(() => removeWatchAction(id), setError);
        setBusy("");
        if (result?.error) setError(result.error);
        if (result?.watches) setWatches(result.watches);
    };

    return (
        <section className="flex flex-col gap-2">
            {phone ? (
                <div className="flex flex-wrap items-center gap-2">
                    <Button disabled={busy !== ""} onClick={() => void add()}>
                        {t("watch.list.addPaired")}
                    </Button>
                    {sent ? <p className={cn(settingType.body, "text-muted-foreground")}>{t("watch.list.sent")}</p> : null}
                </div>
            ) : null}
            <h2 className="text-sm font-medium">{t("watch.list.title")}</h2>
            {error ? <p role="alert" className={cn(settingType.body, "text-destructive")}>{error}</p> : null}
            {watches.length === 0 ? (
                <p className={cn(settingType.body, "text-muted-foreground")}>{t("watch.list.none")}</p>
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                    {watches.map((watch) => (
                        <li key={watch.id} className="flex items-center gap-2 p-2">
                            <Watch aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate text-sm" title={watch.name}>
                                {watch.name}
                            </span>
                            <Button
                                variant="ghost"
                                size="sm"
                                disabled={busy !== ""}
                                onClick={() => void remove(watch.id)}
                                aria-label={t("watch.list.removeName", { name: watch.name })}
                            >
                                {t("watch.list.remove")}
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
