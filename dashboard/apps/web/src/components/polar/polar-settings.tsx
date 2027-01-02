"use client";

/**
 * The sections of Polar's settings page (/polar/settings), opened from the
 * gear in Polar's header: what it remembers about the person (with the switch
 * that turns memory off), the tools it may use, and what they keep. Every
 * change shows at once and is put back if the server refuses it.
 */

import { ChevronRight, Download, Search, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { settingsSection } from "@/lib/polar/settings-path";
import { MCP_CATEGORIES, type McpCategory } from "@/lib/mcp/scope-table";
import { useId, useState } from "react";
import {
    Button,
    buttonVariants,
    cn,
    Input,
    PolarisMark,
    Skeleton,
    Switch
} from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { useSettingsModels } from "@/components/polar/settings-models";
import { serversOffOf, useToolPrefs, type ToolPrefs } from "@/components/polar/tool-prefs";
import {
    groupToolsByServer,
    type ServedTool,
    type ToolServerGroup
} from "@/lib/polar/tool-servers";
import { Section } from "@/components/polar/settings-section";

// The memory section lives in its own file; re-exported so the settings page
// keeps importing every section from here.
export { MemorySettings, noteProblem } from "@/components/polar/memory-settings";

/** The largest export file the import sends; the server holds the same cap. */
const IMPORT_MAX_BYTES = 8 * 1024 * 1024;

/** Everything the person has with Polar, as a download, and a chat export
 *  read back in as a new chat. */
export function DataSettings() {
    const t = useTranslations("polar");
    const router = useRouter();
    const [choose, chooser] = useChooseFiles();
    const [importing, setImporting] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    const importFile = async (file: File) => {
        setProblem(null);
        if (file.size > IMPORT_MAX_BYTES) return setProblem(t("settings.data.importErrors.large"));
        setImporting(true);
        try {
            const response = await fetch("/api/polar/import", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: await file.text()
            });
            const answer = (await response.json().catch(() => null)) as { id?: string; error?: string } | null;
            if (response.ok && answer?.id) return router.push(`/polar?thread=${encodeURIComponent(answer.id)}`);
            const known = ["large", "json", "version", "shape", "empty", "rate_limited"] as const;
            const said = known.find((reason) => reason === answer?.error) ?? "failed";
            setProblem(t(`settings.data.importErrors.${said}`));
        } catch {
            setProblem(t("settings.data.importErrors.failed"));
        } finally {
            setImporting(false);
        }
    };

    return (
        <Section title={t("settings.data.title")} description={t("settings.data.intro")}>
            <div className="flex flex-wrap gap-2">
                <a
                    href="/api/polar/export"
                    download
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                    <Download />
                    {t("settings.data.exportAll")}
                </a>
                <Button
                    variant="outline"
                    size="sm"
                    disabled={importing}
                    onClick={async () => {
                        const [file] = await choose({ accept: ".json,application/json", onFailed: setProblem });
                        if (file) void importFile(file);
                    }}
                >
                    <Upload />
                    {importing ? t("settings.data.importing") : t("settings.data.import")}
                </Button>
                {chooser}
            </div>
            <p className="text-sm text-muted-foreground">{t("settings.data.importHint")}</p>
            {problem ? (
                <p role="alert" className="text-sm text-danger">
                    {problem}
                </p>
            ) : null}
        </Section>
    );
}

/** One switch in the tools list: the name, and whether it is offered. */
function ToolRow({
    label,
    checked,
    disabled,
    onChange
}: {
    label: string;
    checked: boolean;
    disabled?: boolean;
    onChange: (on: boolean) => void;
}) {
    return (
        <li className="flex min-w-0 items-center gap-3 py-1.5 pointer-coarse:min-h-11">
            <span className="min-w-0 flex-1 truncate text-sm" title={label}>
                {label}
            </span>
            <Switch checked={checked} disabled={disabled} aria-label={label} onChange={onChange} />
        </li>
    );
}

/** A server's mark: Polaris's own star, or the connector's first letter. */
function ServerMark({ group }: { group: ToolServerGroup }) {
    if (group.kind === "polaris") return <PolarisMark nameClassName="hidden" />;
    return (
        <span
            aria-hidden
            className="flex size-[18px] shrink-0 items-center justify-center rounded bg-muted text-[0.6875rem] font-semibold uppercase text-muted-foreground"
        >
            {Array.from(group.name.trim())[0] ?? "?"}
        </span>
    );
}

/** The label of one of Polaris's tool categories, as the consent screen words them;
 *  anything else is shown as it came. */
function useCategoryLabel(): (category: string) => string {
    const t = useTranslations("polar");
    return (category) =>
        (MCP_CATEGORIES as readonly string[]).includes(category)
            ? t(`settings.tools.categories.${category as McpCategory}`)
            : category;
}

/** A server's tools under their categories, in the categories' own order;
 *  tools with none (a connector's) as one unheaded list. */
function byCategory(
    tools: ToolServerGroup["tools"]
): { category: string | null; tools: ToolServerGroup["tools"] }[] {
    const order = MCP_CATEGORIES as readonly string[];
    const groups = new Map<string | null, ToolServerGroup["tools"]>();
    for (const tool of tools) {
        const key = tool.category ?? null;
        groups.set(key, [...(groups.get(key) ?? []), tool]);
    }
    const rank = (category: string | null) => {
        const index = category === null ? -1 : order.indexOf(category);
        return index === -1 ? order.length : index;
    };
    return [...groups]
        .sort(([a], [b]) => rank(a) - rank(b))
        .map(([category, list]) => ({ category, tools: list }));
}

/** One MCP server: its switch, and its tools behind a disclosure. */
function ServerRow({
    group,
    shown,
    on,
    off,
    searching,
    onServer,
    onTool
}: {
    group: ToolServerGroup;
    /** The tools listed: all of them, or the ones a search found. */
    shown: ToolServerGroup["tools"];
    /** Results are shown open: finding a tool and then hunting for it would be no use. */
    searching: boolean;
    on: boolean;
    off: readonly string[];
    onServer: (on: boolean) => void;
    onTool: (name: string, on: boolean) => void;
}) {
    const t = useTranslations("polar");
    const categoryLabel = useCategoryLabel();
    const [opened, setOpen] = useState(false);
    const [folded, setFolded] = useState(false);
    if (folded && !searching) setFolded(false);
    const open = searching ? !folded : opened;
    const listId = useId();
    const name = group.kind === "polaris" ? t("settings.tools.polaris") : group.name;
    const total = group.tools.length;
    const chosen = group.tools.filter((tool) => !off.includes(tool.name)).length;
    return (
        <li className="py-1.5">
            <div className="flex min-w-0 items-center gap-2">
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={listId}
                    onClick={() => (searching ? setFolded(!folded) : setOpen(!opened))}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 text-start hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <ChevronRight
                        aria-hidden
                        className={cn(
                            "size-3.5 shrink-0 text-foreground-subtle transition-transform duration-fast",
                            open && "rotate-90"
                        )}
                    />
                    <ServerMark group={group} />
                    <span className="min-w-0 truncate text-sm font-medium" title={name}>
                        {name}
                    </span>
                    {group.kind === "polaris" ? (
                        <span className="min-w-0 max-w-full shrink-0 truncate rounded bg-muted px-1.5 py-0.5 text-[0.6875rem] text-muted-foreground" title={t("settings.tools.builtIn")}>
                            {t("settings.tools.builtIn")}
                        </span>
                    ) : null}
                    <span className="ms-auto shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                        {on
                            ? t("settings.tools.count", { on: chosen, total })
                            : t("settings.tools.serverOff")}
                    </span>
                </button>
                <Switch
                    checked={on}
                    aria-label={t("settings.tools.serverToggle", { server: name })}
                    onChange={onServer}
                />
            </div>
            {open ? (
                <div id={listId} className="ps-6">
                    {!on ? (
                        <p className="pt-1 text-xs text-muted-foreground">
                            {t("settings.tools.offNote", { server: name })}
                        </p>
                    ) : null}
                    {byCategory(shown).map(({ category, tools }) => (
                        <div key={category ?? ""} className="min-w-0">
                            {category ? (
                                <p className="truncate pt-2 text-xs font-medium text-muted-foreground" title={categoryLabel(category)}>
                                    {categoryLabel(category)}
                                </p>
                            ) : null}
                            <ul className="flex flex-col divide-y divide-border">
                                {tools.map((tool) => (
                                    <ToolRow
                                        key={tool.name}
                                        label={tool.title}
                                        checked={!off.includes(tool.name)}
                                        disabled={!on}
                                        onChange={(next) => onTool(tool.name, next)}
                                    />
                                ))}
                            </ul>
                        </div>
                    ))}
                </div>
            ) : null}
        </li>
    );
}

/**
 * What Polar may use in a chat, by the MCP server each tool comes from:
 * Polaris's own (built in), then every connector. A tool or a server switched
 * off here is not offered to the model at all, so it can neither use it nor
 * ask to. Web search is the administrator's to allow before it is the
 * reader's to use.
 */
export function ToolSettings({
    webAllowed,
    connectorsAllowed = false,
    connectorsListed = true,
    tools,
    prefs,
    onWeb,
    onPage,
    onTool,
    onServer
}: {
    webAllowed: boolean;
    /** Whether the deployment lets this person use their own MCP connectors. */
    connectorsAllowed?: boolean;
    /** Whether this page shows the connectors section the link goes to. */
    connectorsListed?: boolean;
    tools: Record<string, ServedTool>;
    prefs: ToolPrefs;
    onWeb: (on: boolean) => void;
    /** Whether the page this person is on goes with each message. */
    onPage: (on: boolean) => void;
    onTool: (name: string, on: boolean) => void;
    onServer: (server: string, on: boolean) => void;
}) {
    const t = useTranslations("polar");
    const categoryLabel = useCategoryLabel();
    const serversOff = serversOffOf(prefs, tools);
    const [query, setQuery] = useState("");
    const wanted = query.trim().toLowerCase();
    const matches = (text: string) => text.toLowerCase().includes(wanted);
    const groups = groupToolsByServer(tools).filter(
        (group) => group.kind === "polaris" || connectorsAllowed
    );
    const found = groups.flatMap((group) => {
        const name = group.kind === "polaris" ? t("settings.tools.polaris") : group.name;
        if (!wanted || matches(name)) return [{ group, shown: group.tools }];
        const hits = group.tools.filter(
            (tool) =>
                matches(tool.title) ||
                matches(tool.name) ||
                (tool.category !== undefined && matches(categoryLabel(tool.category)))
        );
        return hits.length > 0 ? [{ group, shown: hits }] : [];
    });
    const showWeb = matches(t("web.toggle"));
    const showPage = matches(t("settings.tools.sharePage"));
    return (
        <Section title={t("settings.tools.title")} description={t("settings.tools.intro")}>
            <div className="relative min-w-0">
                <Search
                    aria-hidden
                    className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-foreground-subtle"
                />
                <Input
                    type="search"
                    value={query}
                    aria-label={t("settings.tools.search")}
                    placeholder={t("settings.tools.search")}
                    className="ps-8"
                    onChange={(event) => setQuery(event.target.value)}
                />
            </div>
            <ul className="flex flex-col divide-y divide-border">
                {showWeb ? (
                    <ToolRow
                        label={t("web.toggle")}
                        checked={webAllowed && prefs.webOn}
                        disabled={!webAllowed}
                        onChange={onWeb}
                    />
                ) : null}
                {showWeb && !webAllowed ? (
                    <li className="pb-1.5 text-xs text-muted-foreground">
                        {t("settings.tools.webOff")}
                    </li>
                ) : null}
                {showPage ? (
                    <ToolRow
                        label={t("settings.tools.sharePage")}
                        checked={prefs.pageOn}
                        onChange={onPage}
                    />
                ) : null}
                {found.map(({ group, shown }) => (
                    <ServerRow
                        key={group.id}
                        group={group}
                        shown={shown}
                        on={!serversOff.includes(group.id)}
                        off={prefs.toolsOff}
                        searching={wanted !== ""}
                        onServer={(on) => onServer(group.id, on)}
                        onTool={onTool}
                    />
                ))}
            </ul>
            {found.length === 0 && !showWeb && !showPage ? (
                <p className="text-sm text-muted-foreground">{t("settings.tools.noMatch")}</p>
            ) : null}
            {connectorsAllowed && connectorsListed ? (
                <p className="text-xs">
                    <a
                        href={settingsSection("connectors")}
                        className="text-primary hover:underline"
                    >
                        {t("settings.tools.manageConnectors")}
                    </a>
                </p>
            ) : null}
        </Section>
    );
}

/** The tools section on the settings page: the list as last seen at once,
 *  then the server's. `connectorsListed` says whether the page shows the
 *  connectors section the link under the list goes to. */
export function PolarToolSettings({ connectorsListed = true }: { connectorsListed?: boolean }) {
    const { prefs, setWeb, setPage, setTool, setServer } = useToolPrefs();
    const { answer, failed, retry } = useSettingsModels();
    const t = useTranslations("polar");
    if (!answer) {
        return (
            <Section title={t("settings.tools.title")} description={t("settings.tools.intro")}>
                {failed ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-3" role="alert">
                        <p className="min-w-0 flex-[1_1_16rem] text-xs text-danger">
                            {t("settings.tools.loadFailed")}
                        </p>
                        <Button className="ms-auto" size="sm" variant="outline" onClick={retry}>
                            {t("settings.tools.retry")}
                        </Button>
                    </div>
                ) : (
                    <>
                        <Skeleton className="h-8 w-full" />
                        <Skeleton className="h-8 w-full" />
                        <Skeleton className="h-8 w-full" />
                    </>
                )}
            </Section>
        );
    }
    return (
        <ToolSettings
            webAllowed={answer.web}
            connectorsAllowed={answer.connectors}
            connectorsListed={connectorsListed}
            tools={answer.tools}
            prefs={prefs}
            onWeb={setWeb}
            onPage={setPage}
            onTool={setTool}
            onServer={(server, on) => setServer(server, on, answer.tools)}
        />
    );
}
