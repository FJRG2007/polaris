"use client";

/**
 * How an ARK world is played: the rates, what hurts whom, and the handful of
 * switches that decide whether the game is bearable at all.
 *
 * Nothing here is live. ARK reads every one of these when it starts, so a change
 * is a change to what the server will next be launched with - which the screen
 * says on every save rather than pretending a slider moved something. The restart
 * that applies them is offered here too, because otherwise the honest note about
 * "the next start" is a dead end.
 *
 * Each row shows one of three things, and the difference matters. A value Polaris
 * has pinned is what the server is launched with. A value it has not is whatever
 * the game's own settings file says, shown as its current reading. A setting
 * nothing has ever touched shows what the game does by itself. Unsetting a row
 * takes it back to the second or third of those, which is not the same as writing
 * the default in - the default moves between releases.
 */

import * as actions from "./ark-actions";
import { useGameText, useSchemaText } from "../game-text";
import { hostUi } from "@polaris/app-host/client";
import { RestartPlanner } from "./restart-planner";
import { useCallback, useEffect, useState } from "react";
import type { ArkRules } from "../../lib/ark/settings-service";
import { AlertTriangle, Info, Loader2, RefreshCw, RotateCcw, Search } from "lucide-react";
import {
    Button,
    Card,
    CardBody,
    Input,
    Skeleton,
    Switch,
    cn,
    useOptimisticToggle
} from "@polaris/ui";
import {
    arkSettingGroups,
    normalizeArkValue,
    switchIsOn,
    switchValue,
    type ArkSetting
} from "../../lib/ark/settings";

const { writeSnapshot } = hostUi.snapshotCache;
const { useKeptSnapshot } = hostUi.liveRead;
const { mergeUnchanged } = hostUi.structuralMerge;

/** How old the kept settings may be and still paint first on a revisit. */
const KEPT_RULES_MS = 24 * 3_600_000;

export function ArkRules({
    installedAppId,
    canManage,
    playersOnline = 0,
    running
}: {
    installedAppId: string;
    /** False for somebody who may watch the server and not change it. */
    canManage: boolean;
    /** Whether the server is up. Everything here is a file inside its container,
     *  so a stopped server can be neither read nor changed. */
    /** Who a restart now would disconnect. */
    playersOnline?: number;
    running: boolean;
}) {
    const t = useGameText("ark");
    const schemaText = useSchemaText();
    // What this tab last read paints first, so a revisit is not a skeleton while
    // the file is read inside the container again; the read replaces what moved.
    const rulesKey = `ark-rules:${installedAppId}`;
    const [rules, setRules] = useState<ArkRules | null>(null);
    const [loading, setLoading] = useState(true);
    useKeptSnapshot<ArkRules>(rulesKey, KEPT_RULES_MS, (kept) => {
        setRules((current) => current ?? kept.value);
        setLoading(false);
    });
    // Whether this visit's own read has answered. The kept values only paint: no
    // row can be typed into or switched until the file has been read again.
    const [fresh, setFresh] = useState(false);
    useEffect(() => {
        if (fresh && rules) writeSnapshot(rulesKey, rules);
    }, [fresh, rulesKey, rules]);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    /** Whether anything has been changed since this screen was opened, which is
     *  what makes the restart worth offering rather than a button that is always
     *  there. */
    const [changed, setChanged] = useState(false);
    const [query, setQuery] = useState("");

    /**
     * The groups to draw, narrowed to what was asked for.
     *
     * The key is matched as well as the words. Somebody looking for a setting
     * here has almost always just read its name somewhere else -
     * `OverrideOfficialDifficulty`, `BabyMatureSpeedMultiplier` - and the row
     * they want says "Difficulty" and "How fast babies grow", which are the
     * right words to read and the wrong ones to search for.
     */
    const shown = arkSettingGroups()
        .map((group) => {
            const wanted = query.trim().toLowerCase();
            if (!wanted) return group;
            const matches = group.settings.filter((setting) =>
                [setting.key, t(setting.label), setting.hint ? t(setting.hint) : "", t(group.group)]
                    .join(" ")
                    .toLowerCase()
                    .includes(wanted)
            );
            return { ...group, settings: matches };
        })
        .filter((group) => group.settings.length > 0);

    const load = useCallback(async () => {
        const result = await actions.readArkRulesAction(installedAppId);
        setRules((current) => mergeUnchanged(current, result));
        setFresh(true);
        setLoading(false);
    }, [installedAppId]);

    useEffect(() => {
        void load();
    }, [load]);

    /** Pin one setting, or unpin it with null. What comes back is what the file
     *  now holds, so the row never shows something that was not written. */
    async function apply(
        setting: ArkSetting,
        value: string | null
    ): Promise<{ error: string } | undefined> {
        if (value !== null && normalizeArkValue(setting, value) === null) {
            const message = t("rules.badValue", { name: t(setting.label) });
            setError(message);
            return { error: message };
        }
        setBusy(setting.key);
        setError(null);
        const result = await actions.setArkRulesAction(installedAppId, { [setting.key]: value });
        setBusy(null);
        if (result.error || !result.rules) {
            const message = result.error ?? t("rules.saveFailed");
            setError(message);
            return { error: message };
        }
        setRules(result.rules);
        setChanged(true);
        return undefined;
    }

    const reason = schemaText(rules?.reason) ?? null;

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm text-muted-foreground">{t("rules.theseAreWhatTheServer")}</p>
                <Button
                    size="icon"
                    variant="ghost"
                    className="ms-auto"
                    aria-label={t("rules.readTheSettingsAgain")}
                    title={t("rules.readTheSettingsAgain")}
                    disabled={loading}
                    onClick={() => {
                        setLoading(true);
                        void load();
                    }}
                >
                    <RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} />
                </Button>
            </div>

            {error && (
                <Card>
                    <CardBody className="flex items-start gap-2 py-3 text-sm text-danger">
                        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                        <span>{error}</span>
                    </CardBody>
                </Card>
            )}

            {reason && (
                <Card>
                    <CardBody className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
                        <Info className="size-4 shrink-0" aria-hidden />
                        <span>{reason}</span>
                    </CardBody>
                </Card>
            )}

            {/* Only once something has actually been changed, or while a restart is
                already booked: a restart button that is always on screen is one
                somebody presses by accident. */}
            {canManage && (
                <RestartPlanner
                    installedAppId={installedAppId}
                    running={running}
                    playersOnline={playersOnline}
                    changed={changed}
                    reason={t("rules.restartReason")}
                    onRestarted={() => {
                        setChanged(false);
                        void load();
                    }}
                />
            )}

            {/* Forty-odd rows in six groups, and somebody arriving here has
                usually just read the name of one on a wiki. Matched against the
                key as well as the words, which is the half that makes that
                arrival work. The catalog is Polaris' own, so the search and
                every row are drawn at once; only the values wait for the
                container. */}
            <label className="relative">
                <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("rules.findASettingByWhat")}
                    aria-label={t("rules.findASetting")}
                    className="ps-8"
                />
            </label>

            {shown.map((group) => (
                <div key={group.group} className="flex flex-col gap-1">
                    <p className="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t(group.group)}
                    </p>
                    <Card>
                        <CardBody className="flex flex-col gap-0 py-0">
                            {group.settings.map((setting, index) => (
                                <SettingRow
                                    key={setting.key}
                                    setting={setting}
                                    pinned={rules?.overrides[setting.key] ?? null}
                                    live={rules?.live[setting.key] ?? null}
                                    first={index === 0}
                                    busy={busy === setting.key}
                                    loading={loading}
                                    disabled={!canManage || !running || !fresh}
                                    onChange={(value) => void apply(setting, value)}
                                    onSwitch={(value) => apply(setting, value)}
                                />
                            ))}
                        </CardBody>
                    </Card>
                </div>
            ))}

            {shown.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("rules.noMatch", { query })}</p>
            ) : null}

            <p className="text-xs text-muted-foreground">{t("rules.polarisWritesTheseAsLaunch")}</p>

            {/* Two things people come to this screen for that are not here, because
                the game does not have them. Saying so is the only useful answer:
                the alternative is somebody reading forty rows looking for a switch
                that was never written. */}
            <p className="text-xs text-muted-foreground">{t("rules.arkHasNoSettingFor")}</p>
        </div>
    );
}

function SettingRow({
    setting,
    pinned,
    live,
    first,
    busy,
    loading,
    disabled,
    onChange,
    onSwitch
}: {
    setting: ArkSetting;
    /** What Polaris launches the server with, or null for a setting it does not
     *  pin. */
    pinned: string | null;
    /** What the game's own file says, for a setting Polaris does not pin. */
    live: string | null;
    /** The first row carries no divider above it. */
    first: boolean;
    busy: boolean;
    /** While the values are still being read: the row is drawn, its control is
     *  an outline rather than a default that would flip once the value lands. */
    loading: boolean;
    disabled: boolean;
    onChange: (value: string | null) => void;
    /** A switch's new value, saved at once; a refused save puts the switch back. */
    onSwitch: (value: string) => Promise<unknown>;
}) {
    const t = useGameText("ark");
    // What the row shows: what is pinned, else what the game says, else nothing -
    // and the note under it says which of the three this is.
    const shown = pinned ?? live ?? "";
    const [on, setOn] = useOptimisticToggle(
        setting.type === "boolean" && switchIsOn(setting, shown),
        (next) => onSwitch(switchValue(setting, next)),
        // `apply` has already said why on the screen.
        { onRefused: () => undefined }
    );
    const [draft, setDraft] = useState(shown);
    useEffect(() => setDraft(shown), [shown]);

    // A switch is described as on or off rather than as the True or False in the
    // file: for the settings ARK names `DisableSomething` those two words are
    // opposites, and printing the raw one is the same trap as drawing it.
    const said =
        setting.type === "boolean"
            ? t(switchIsOn(setting, live ?? "") ? "rules.on" : "rules.off")
            : live;
    // "on" and "off" are the table's own words for a switch nobody has set.
    const fallback =
        setting.fallback === "on"
            ? t("rules.on")
            : setting.fallback === "off"
              ? t("rules.off")
              : setting.fallback;
    const source =
        loading || pinned !== null
            ? null
            : live !== null
              ? t("rules.fileSays", { value: said })
              : t("rules.notSet", { fallback });

    return (
        <div
            className={cn(
                "flex flex-wrap items-center justify-between gap-3 py-3",
                !first && "border-t border-border"
            )}
        >
            <div className="min-w-0 flex-[1_1_16rem]">
                <p className="flex items-center gap-2 text-sm font-medium">
                    {t(setting.label)}
                    {/* What ARK calls it. Quiet, because it is not what the row
                        is for - and present, because it is what somebody who
                        came here from a wiki is holding, and without it they are
                        reading forty rows of prose looking for a word that
                        appears in none of them. */}
                    <code className="min-w-0 truncate font-mono text-[0.6875rem] font-normal text-foreground-subtle">
                        {setting.key}
                    </code>
                    {busy && (
                        <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
                    )}
                </p>
                {setting.hint && <p className="text-xs text-muted-foreground">{t(setting.hint)}</p>}
                {source && <p className="text-xs text-muted-foreground">{source}</p>}
            </div>
            {loading ? (
                <Skeleton
                    className={
                        setting.type === "boolean"
                            ? "h-5 w-9 shrink-0 rounded-full"
                            : "h-9 w-28 shrink-0"
                    }
                />
            ) : (
                <div className="ms-auto flex items-center gap-2">
                    {/* Only offered for a setting Polaris is pinning: there is nothing
                        to take back otherwise, and a button that does nothing is worse
                        than no button. */}
                    {pinned !== null && (
                        <Button
                            size="icon"
                            variant="ghost"
                            aria-label={t("rules.stopSetting", { name: t(setting.label) })}
                            title={t("rules.leaveItToTheGame")}
                            disabled={disabled || busy}
                            onClick={() => onChange(null)}
                        >
                            <RotateCcw className="size-4" />
                        </Button>
                    )}
                    {setting.type === "boolean" ? (
                        <Switch
                            aria-label={t(setting.label)}
                            disabled={disabled}
                            // Through the setting rather than straight off the text: a
                            // few of ARK's switches are named `DisableSomething`, and
                            // drawing those as they are stored is how somebody turns
                            // gamma on and finds it off.
                            checked={on}
                            onChange={setOn}
                        />
                    ) : (
                        <Input
                            type="number"
                            className="w-28"
                            aria-label={t(setting.label)}
                            disabled={disabled || busy}
                            min={setting.min}
                            max={setting.max}
                            step={setting.decimal ? "0.1" : "1"}
                            placeholder={setting.fallback}
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                            // Committed on blur and on Enter rather than per keystroke:
                            // a write per digit would set the rate to 1, then 12, then
                            // 125.
                            onBlur={() => draft !== shown && onChange(draft)}
                            onKeyDown={(event) => {
                                if (event.key === "Enter" && draft !== shown) onChange(draft);
                            }}
                            title={
                                setting.min !== undefined && setting.max !== undefined
                                    ? t("rules.range", { min: setting.min, max: setting.max })
                                    : undefined
                            }
                        />
                    )}
                </div>
            )}
        </div>
    );
}
