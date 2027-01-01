"use client";

/**
 * The gateway key tools beside Add connection: importing keys from a pasted
 * `.env`, exporting them, and how calls spread over a provider's keys.
 *
 * The same component on both owners' screens; each hands in its own actions,
 * which establish whose keys these are. The import preview never holds a key
 * it did not already have - the paste stays in the dialog, and the server
 * answers with masked hints. An export with the keys in it asks this session
 * to prove itself first (`StepUpDialog`, `model-key-export`), then downloads.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Ellipsis, RefreshCw, Upload } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { StepUpDialog } from "@/components/step-up-dialog";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { KEY_STRATEGIES, type KeyStrategy } from "@/lib/polar/router/distribution";
import { EXPORT_FORMATS, IMPORT_TEXT_MOST, type ExportFormat } from "@/lib/agents/key-transfer";
import type {
    ExportResult,
    ImportOutcome,
    ImportPreview,
    ImportPreviewRow,
    ImportResult
} from "@/lib/agents/key-transfer-actions";
import {
    Badge,
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    SegmentedControl,
    Select,
    cn,
    settingType
} from "@polaris/ui";
import { CodeEditor } from "@/components/json-view";

export interface GatewayKeyToolActions {
    preview: (input: unknown) => Promise<ImportPreview>;
    importKeys: (input: unknown) => Promise<ImportResult>;
    exportKeys: (input: unknown) => Promise<ExportResult>;
    strategy: (input: unknown) => Promise<{ error?: string }>;
}

/** A provider the owner holds keys for, with how its calls spread. */
export interface StrategyRow {
    slug: string;
    name: string;
    keys: number;
    strategy: KeyStrategy;
}

/** Most providers the strategy list draws; a person with more spreads the
 *  rest from a later visit, ordered by how many keys they hold. */
const STRATEGY_ROWS_MOST = 50;

export function GatewayKeyTools({
    actions,
    providers
}: {
    actions: GatewayKeyToolActions;
    providers: readonly StrategyRow[];
}) {
    const t = useTranslations("polar");
    const [importing, setImporting] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [rotating, setRotating] = useState(false);
    const spread = providers.filter((row) => row.keys >= 2).slice(0, STRATEGY_ROWS_MOST);

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        size="icon-sm"
                        variant="outline"
                        className="shrink-0 [@media(pointer:coarse)]:size-11"
                        aria-label={t("gatewayKeys.tools.title")}
                        title={t("gatewayKeys.tools.title")}
                    >
                        <Ellipsis className="size-4 shrink-0" />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-48">
                    <DropdownMenuItem onSelect={() => setImporting(true)}>
                        <Upload />
                        {t("gatewayKeys.tools.import")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setExporting(true)}>
                        <Download />
                        {t("gatewayKeys.tools.export")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setRotating(true)}>
                        <RefreshCw />
                        {t("gatewayKeys.tools.rotation")}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            {rotating ? (
                <Dialog open onOpenChange={(open) => (open ? undefined : setRotating(false))}>
                    <DialogContent className="max-w-lg">
                        <DialogHeader>
                            <DialogTitle>{t("gatewayKeys.tools.rotation")}</DialogTitle>
                        </DialogHeader>
                        <StrategyList rows={spread} onChoose={actions.strategy} />
                    </DialogContent>
                </Dialog>
            ) : null}
            {importing ? <ImportDialog actions={actions} onClose={() => setImporting(false)} /> : null}
            {exporting ? <ExportDialog exportKeys={actions.exportKeys} onClose={() => setExporting(false)} /> : null}
        </>
    );
}

/** Each provider with two keys or more, and how its calls spread over them. */
export function StrategyList({
    rows,
    onChoose
}: {
    rows: readonly StrategyRow[];
    onChoose: GatewayKeyToolActions["strategy"];
}) {
    const t = useTranslations("polar");
    const router = useRouter();
    const [chosen, setChosen] = useState<Record<string, KeyStrategy>>({});
    const [error, setError] = useState<string | null>(null);
    if (rows.length === 0) {
        return <p className={cn(settingType.hint, "rounded-md border border-border px-3 py-2")}>{t("gatewayKeys.strategy.none")}</p>;
    }
    const options = KEY_STRATEGIES.map((value) => ({ value, label: t(`gatewayKeys.strategy.${value}`) }));
    const choose = async (row: StrategyRow, strategy: KeyStrategy) => {
        const before = chosen[row.slug] ?? row.strategy;
        setChosen((current) => ({ ...current, [row.slug]: strategy }));
        setError(null);
        const result = await runAction(() => onChoose({ provider: row.slug, strategy }), setError);
        if (!result || result.error) {
            setChosen((current) => ({ ...current, [row.slug]: before }));
            if (result?.error) setError(result.error);
            return;
        }
        router.refresh();
    };
    return (
        <div className="flex flex-col gap-2">
            <div className="min-w-0">
                <h3 className="text-xs font-medium text-foreground">{t("gatewayKeys.strategy.title")}</h3>
                <p className={settingType.hint}>{t("gatewayKeys.strategy.hint")}</p>
            </div>
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                {rows.map((row) => {
                    const value = chosen[row.slug] ?? row.strategy;
                    return (
                        <li key={row.slug} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                            <span className="min-w-0 flex-1">
                                <span className={cn(settingType.title, "block truncate")} title={row.name}>
                                    {row.name}
                                </span>
                                <span className={settingType.hint}>
                                    {t(`gatewayKeys.strategy.${value}Hint`)} {t("gatewayKeys.strategy.keys", { count: row.keys })}
                                </span>
                            </span>
                            <Select
                                className="w-44 shrink-0"
                                aria-label={t("gatewayKeys.strategy.label", { provider: row.name })}
                                value={value}
                                onValueChange={(next) => void choose(row, next as KeyStrategy)}
                                options={options}
                            />
                        </li>
                    );
                })}
            </ul>
            {error ? (
                <p className={settingType.error} role="alert">
                    {error}
                </p>
            ) : null}
        </div>
    );
}

const OUTCOME_TONE: Record<ImportOutcome["state"], "success" | "warning" | "danger" | "neutral"> = {
    added: "success",
    warning: "warning",
    refused: "danger",
    duplicate: "neutral",
    unknown: "neutral"
};

/** The keys a row would import by default: matched to a provider, and not a
 *  duplicate of a stored key or of an earlier line. Pure. */
export function defaultPicks(rows: readonly ImportPreviewRow[]): Set<number> {
    return new Set(rows.filter((row) => row.provider && !row.duplicate).map((row) => row.index));
}

function ImportDialog({ actions, onClose }: { actions: GatewayKeyToolActions; onClose: () => void }) {
    const t = useTranslations("polar");
    const tc = useTranslations("common");
    const router = useRouter();
    const [text, setText] = useState("");
    const [preview, setPreview] = useState<ImportPreview | null>(null);
    const [picks, setPicks] = useState<Set<number>>(new Set());
    const [outcomes, setOutcomes] = useState<ImportOutcome[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const rows = preview?.rows ?? [];
    const tooLong = text.length > IMPORT_TEXT_MOST;

    const read = async () => {
        if (busy || tooLong || !text.trim()) return;
        setBusy(true);
        setError(null);
        setOutcomes(null);
        const result = await runAction(() => actions.preview({ text }), setError);
        setBusy(false);
        if (!result) return;
        if (result.error) {
            setError(result.error);
            return;
        }
        setPreview(result);
        setPicks(defaultPicks(result.rows ?? []));
    };

    const store = async () => {
        if (busy || picks.size === 0) return;
        setBusy(true);
        setError(null);
        const result = await runAction(() => actions.importKeys({ text, picks: [...picks] }), setError);
        setBusy(false);
        if (!result) return;
        if (result.error) {
            setError(result.error);
            return;
        }
        setOutcomes(result.outcomes ?? []);
        router.refresh();
    };

    const outcomeOf = new Map((outcomes ?? []).map((outcome) => [outcome.index, outcome]));
    const toggle = (index: number, on: boolean) =>
        setPicks((current) => {
            const next = new Set(current);
            if (on) next.add(index);
            else next.delete(index);
            return next;
        });

    return (
        <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
            <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("gatewayKeys.import.title")}</DialogTitle>
                    <DialogDescription>{t("gatewayKeys.import.hint")}</DialogDescription>
                </DialogHeader>
                <label className={cn(settingType.body, "flex flex-col gap-1")}>
                    <span>{t("gatewayKeys.import.paste")}</span>
                    {/* A .env file is shell assignments: painted as bash, as the repo's other shell fields are. */}
                    <CodeEditor
                        language="bash"
                        value={text}
                        label={t("gatewayKeys.import.paste")}
                        className="max-h-72"
                        placeholder={t("gatewayKeys.import.placeholder")}
                        invalid={tooLong}
                        onChange={(next) => {
                            setText(next);
                            setPreview(null);
                            setOutcomes(null);
                        }}
                    />
                    {tooLong ? <span className={settingType.error}>{t("gatewayKeys.errors.tooLong")}</span> : null}
                </label>
                {preview ? (
                    rows.length === 0 ? (
                        <p className={settingType.hint}>{t("gatewayKeys.import.nothing")}</p>
                    ) : (
                        <div className="overflow-x-auto rounded-md border border-border">
                            <table className={cn(settingType.body, "w-full min-w-[32rem]")}>
                                <thead className="bg-surface/60 text-start">
                                    <tr>
                                        <th className="w-8 px-3 py-2">
                                            <span className="sr-only">{t("gatewayKeys.import.pick")}</span>
                                        </th>
                                        <th className="px-3 py-2 text-start font-medium">{t("gatewayKeys.import.variable")}</th>
                                        <th className="px-3 py-2 text-start font-medium">{t("gatewayKeys.import.provider")}</th>
                                        <th className="px-3 py-2 text-start font-medium">{t("gatewayKeys.import.key")}</th>
                                        <th className="px-3 py-2 text-start font-medium">{t("gatewayKeys.import.state")}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((row) => {
                                        const outcome = outcomeOf.get(row.index);
                                        return (
                                            <tr key={row.index} className="border-t border-border">
                                                <td className="px-3 py-2">
                                                    <Checkbox
                                                        checked={picks.has(row.index)}
                                                        disabled={!row.provider || outcomes !== null}
                                                        aria-label={t("gatewayKeys.import.pickOne", { variable: row.variable })}
                                                        onChange={(event) => toggle(row.index, event.target.checked)}
                                                    />
                                                </td>
                                                <td className="max-w-[12rem] px-3 py-2">
                                                    <span className="block truncate font-mono" title={row.variable}>
                                                        {row.variable}
                                                    </span>
                                                </td>
                                                <td className="max-w-[10rem] px-3 py-2">
                                                    <span className="block truncate" title={row.providerName ?? undefined}>
                                                        {row.providerName ?? (
                                                            <span className="text-muted-foreground">{t("gatewayKeys.import.unmatched")}</span>
                                                        )}
                                                    </span>
                                                </td>
                                                <td className="px-3 py-2 font-mono text-muted-foreground">{row.hint || "-"}</td>
                                                <td className="max-w-[14rem] px-3 py-2">
                                                    {outcome ? (
                                                        <Badge variant={OUTCOME_TONE[outcome.state]} title={outcome.message}>
                                                            <span className="truncate">{t(`gatewayKeys.import.outcome.${outcome.state}`)}</span>
                                                        </Badge>
                                                    ) : row.duplicate ? (
                                                        <Badge variant="neutral">{t(`gatewayKeys.import.duplicates.${row.duplicate}`)}</Badge>
                                                    ) : row.provider && !row.checkable ? (
                                                        <span className={settingType.hint}>{t("gatewayKeys.import.unchecked")}</span>
                                                    ) : null}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )
                ) : null}
                {preview?.skipped && preview.skipped.length > 0 ? (
                    <p className={settingType.hint}>
                        {t("gatewayKeys.import.skipped", { count: preview.skipped.length, lines: preview.skipped.slice(0, 10).join(", ") })}
                    </p>
                ) : null}
                {error ? (
                    <p className={settingType.error} role="alert">
                        {error}
                    </p>
                ) : null}
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
                        {outcomes ? t("gatewayKeys.import.done") : tc("actions.cancel")}
                    </Button>
                    {outcomes ? null : preview && rows.length > 0 ? (
                        <Button type="button" onClick={() => void store()} disabled={busy || picks.size === 0}>
                            {t("gatewayKeys.import.store", { count: picks.size })}
                        </Button>
                    ) : (
                        <Button type="button" onClick={() => void read()} disabled={busy || tooLong || !text.trim()}>
                            {t("gatewayKeys.import.read")}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Hand a file to the browser as a download. */
function download(file: { name: string; type: string; text: string }): void {
    const url = URL.createObjectURL(new Blob([file.text], { type: file.type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function ExportDialog({ exportKeys, onClose }: { exportKeys: GatewayKeyToolActions["exportKeys"]; onClose: () => void }) {
    const t = useTranslations("polar");
    const tc = useTranslations("common");
    const [format, setFormat] = useState<ExportFormat>("json");
    const [secrets, setSecrets] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [proving, setProving] = useState(false);

    const run = async () => {
        if (busy) return;
        setBusy(true);
        setError(null);
        const result = await runAction(() => exportKeys({ format, secrets }), setError);
        setBusy(false);
        if (!result) return;
        if (result.stepUp) {
            setProving(true);
            return;
        }
        if (result.error || !result.file) {
            setError(result.error ?? null);
            return;
        }
        download(result.file);
        onClose();
    };

    return (
        <>
            <Dialog open={!proving} onOpenChange={(next) => !next && !busy && onClose()}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("gatewayKeys.export.title")}</DialogTitle>
                        <DialogDescription>{t("gatewayKeys.export.hint")}</DialogDescription>
                    </DialogHeader>
                    <div className="flex flex-col gap-3">
                        <SegmentedControl
                            aria-label={t("gatewayKeys.export.format")}
                            value={format}
                            onValueChange={setFormat}
                            options={EXPORT_FORMATS.map((value) => ({ value, label: t(`gatewayKeys.export.formats.${value}`) }))}
                        />
                        <label className={cn(settingType.body, "flex items-start gap-2")}>
                            <Checkbox checked={secrets} onChange={(event) => setSecrets(event.target.checked)} />
                            <span className="min-w-0">
                                <span className="block">{t("gatewayKeys.export.secrets")}</span>
                                <span className={settingType.hint}>{t("gatewayKeys.export.secretsHint")}</span>
                            </span>
                        </label>
                        {error ? (
                            <p className={settingType.error} role="alert">
                                {error}
                            </p>
                        ) : null}
                    </div>
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
                            {tc("actions.cancel")}
                        </Button>
                        <Button type="button" onClick={() => void run()} disabled={busy}>
                            <Download className="size-4 shrink-0" />
                            {t("gatewayKeys.export.run")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <StepUpDialog
                open={proving}
                purpose="model-key-export"
                title={t("gatewayKeys.export.stepUpTitle")}
                description={t("gatewayKeys.export.stepUpHint")}
                onOpenChange={(open) => {
                    if (!open) setProving(false);
                }}
                onProved={async () => {
                    setProving(false);
                    await run();
                }}
            />
        </>
    );
}
