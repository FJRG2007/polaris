"use client";

/** Which TV turns a scene on when it plays, and which of its apps count. */

import * as actions from "./actions";
import { useEffect, useState } from "react";
import { usePlacesT } from "../use-places-t";
import { appKey } from "../../lib/tv-playback";
import { hostUi } from "@polaris/app-host/client";
import type { SceneView } from "../../lib/scenes";
import type { SceneTvSetup } from "../../lib/scene-tv";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
    Input,
    Select,
    Skeleton
} from "@polaris/ui";

const { runAction } = hostUi.runAction;

export function SceneTvDialog({ scene, onClose }: { scene: SceneView; onClose: () => void }) {
    const t = usePlacesT();
    const [setup, setSetup] = useState<SceneTvSetup | null>(null);
    const [deviceId, setDeviceId] = useState("");
    const [apps, setApps] = useState<readonly string[]>([]);
    /** Every name offered, ticked or not. */
    const [offered, setOffered] = useState<readonly string[]>([]);
    const [typed, setTyped] = useState("");
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        let gone = false;
        void (async () => {
            const result = await runAction(() => actions.sceneTvAction(scene.id), setError);
            if (gone || !result) return;
            if (!result.data) return setError(result.error ?? "");
            const chosen = result.data.link?.apps ?? result.data.defaults;
            setSetup(result.data);
            setDeviceId(result.data.link?.deviceId ?? "");
            setApps(chosen);
            setOffered([...new Set([...result.data.defaults, ...chosen])]);
        })();
        return () => {
            gone = true;
        };
    }, [scene.id]);

    const tv = setup?.tvs.find((entry) => entry.id === deviceId);
    const add = (name: string) => {
        const clean = name.trim();
        if (!clean) return;
        const known = offered.find((app) => appKey(app) === appKey(clean));
        if (!known) setOffered([...offered, clean]);
        if (!apps.includes(known ?? clean)) setApps([...apps, known ?? clean]);
        setTyped("");
    };

    const save = async () => {
        setError("");
        setSaving(true);
        const value = deviceId ? { deviceId, apps: [...apps] } : null;
        const result = await runAction(
            () => actions.saveSceneTvAction(scene.id, value),
            setError
        );
        setSaving(false);
        if (result?.error) setError(result.error);
        else if (result) onClose();
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <div className="flex min-w-0 flex-col gap-4">
                    <div>
                        <DialogTitle>{`${t("scenes.tv.title")}: ${scene.name}`}</DialogTitle>
                        <DialogDescription>{t("scenes.tv.hint")}</DialogDescription>
                    </div>
                    {!setup ? (
                        error ? null : (
                            <Skeleton className="h-24 w-full" />
                        )
                    ) : setup.tvs.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("scenes.tv.none")}</p>
                    ) : (
                        <>
                            <div className="space-y-1 text-sm">
                                <span>{t("scenes.tv.device")}</span>
                                <Select
                                    value={deviceId}
                                    onValueChange={setDeviceId}
                                    aria-label={t("scenes.tv.device")}
                                    options={[
                                        { value: "", label: t("scenes.tv.never") },
                                        ...setup.tvs.map((entry) => ({
                                            value: entry.id,
                                            label: entry.name
                                        }))
                                    ]}
                                />
                            </div>
                            {tv ? (
                                <>
                                    <p className="text-xs text-muted-foreground">
                                        {tv.reportsPlayback
                                            ? t("scenes.tv.playState")
                                            : t("scenes.tv.foreground")}
                                    </p>
                                    <fieldset className="space-y-2">
                                        <legend className="text-sm">{t("scenes.tv.apps")}</legend>
                                        <div className="grid grid-cols-2 gap-2">
                                            {offered.map((app) => (
                                                <label
                                                    key={app}
                                                    className="flex min-w-0 items-center gap-2 text-sm"
                                                >
                                                    <Checkbox
                                                        checked={apps.includes(app)}
                                                        onChange={() =>
                                                            setApps(
                                                                apps.includes(app)
                                                                    ? apps.filter((a) => a !== app)
                                                                    : [...apps, app]
                                                            )
                                                        }
                                                    />
                                                    <span className="truncate" title={app}>{app}</span>
                                                </label>
                                            ))}
                                        </div>
                                    </fieldset>
                                    {tv.openApp ? (
                                        <Button variant="outline" onClick={() => add(tv.openApp)}>
                                            {t("scenes.tv.openNow", { app: tv.openApp })}
                                        </Button>
                                    ) : null}
                                    <form
                                        className="flex gap-2"
                                        onSubmit={(event) => {
                                            event.preventDefault();
                                            add(typed);
                                        }}
                                    >
                                        <Input
                                            className="min-w-0 flex-1"
                                            value={typed}
                                            maxLength={80}
                                            placeholder={t("scenes.tv.add")}
                                            aria-label={t("scenes.tv.add")}
                                            onChange={(event) => setTyped(event.target.value)}
                                        />
                                        <Button type="submit" variant="outline" disabled={!typed.trim()}>
                                            {t("scenes.tv.addButton")}
                                        </Button>
                                    </form>
                                </>
                            ) : null}
                        </>
                    )}
                    {error ? (
                        <p role="alert" className="text-sm text-danger-ink">
                            {error}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="outline" onClick={onClose}>
                            {t("scenes.tv.cancel")}
                        </Button>
                        <Button
                            disabled={!setup || saving || (deviceId !== "" && apps.length === 0)}
                            onClick={() => void save()}
                        >
                            {t("scenes.tv.save")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
