/**
 * Another status page's JSON, read into components and incidents. Reads
 * Statuspage (`summary.json`, `components.json`, `incidents.json`), openstatus
 * (`/feed/json`) and Cachet (API responses, alone or gathered as
 * `{ "components": ..., "groups": ..., "incidents": ... }`). Pure.
 */

export type ImportImpact = "minor" | "major" | "critical";
export type ImportState = "investigating" | "identified" | "monitoring" | "resolved";

export interface ImportedComponent {
    readonly name: string;
    readonly description: string;
    readonly group: string;
}

export interface ImportedUpdate {
    readonly state: ImportState;
    readonly body: string;
    readonly at: Date;
}

export interface ImportedIncident {
    readonly title: string;
    readonly impact: ImportImpact;
    readonly state: ImportState;
    readonly startedAt: Date;
    readonly resolvedAt: Date | null;
    readonly components: string[];
    readonly updates: ImportedUpdate[];
}

export interface PageImport {
    readonly source: "statuspage" | "openstatus" | "cachet";
    readonly components: ImportedComponent[];
    readonly incidents: ImportedIncident[];
}

export const MAX_IMPORT_COMPONENTS = 100;
export const MAX_IMPORT_INCIDENTS = 200;
const MAX_UPDATES = 50;

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row =>
    Boolean(value) && typeof value === "object" && !Array.isArray(value);
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(isRow) : []);
const text = (value: unknown, max: number) =>
    typeof value === "string" ? value.trim().slice(0, max) : "";
const moment = (value: unknown): Date | null => {
    if (typeof value !== "string") return null;
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? null : at;
};

const STATES: Readonly<Record<string, ImportState>> = {
    investigating: "investigating",
    identified: "identified",
    monitoring: "monitoring",
    watching: "monitoring",
    resolved: "resolved",
    fixed: "resolved",
    postmortem: "resolved",
    completed: "resolved"
};
/** Cachet 2.x numbers its incident states. */
const CACHET_STATES: readonly ImportState[] = [
    "investigating",
    "investigating",
    "identified",
    "monitoring",
    "resolved"
];
const IMPACTS: Readonly<Record<string, ImportImpact>> = {
    critical: "critical",
    major: "major"
};

const state = (value: unknown): ImportState => {
    const raw = isRow(value) ? value.value : value;
    if (typeof raw === "number") return CACHET_STATES[raw] ?? "investigating";
    const word = text(raw, 40).toLowerCase();
    return STATES[word] ?? CACHET_STATES[Number(word || "1")] ?? "investigating";
};

function component(row: Row, group: string): ImportedComponent | null {
    const name = text(row.name, 80);
    return name ? { name, description: text(row.description, 300), group } : null;
}

function incident(
    title: string,
    impact: ImportImpact,
    updates: ImportedUpdate[],
    fallback: { state: ImportState; startedAt: Date | null; resolvedAt: Date | null },
    components: string[]
): ImportedIncident | null {
    const ordered = [...updates].sort((a, b) => a.at.getTime() - b.at.getTime()).slice(-MAX_UPDATES);
    const startedAt = fallback.startedAt ?? ordered[0]?.at ?? null;
    if (!title || !startedAt) return null;
    const last = ordered[ordered.length - 1];
    const current = last?.state ?? fallback.state;
    const resolvedAt =
        current === "resolved" ? (fallback.resolvedAt ?? last?.at ?? startedAt) : null;
    return {
        title,
        impact,
        state: current,
        startedAt,
        resolvedAt,
        components,
        updates: ordered.length ? ordered : [{ state: current, body: title, at: startedAt }]
    };
}

function statuspage(document: Row): PageImport {
    const list = rows(document.components);
    const groups = new Map(
        list.filter((row) => row.group === true).map((row) => [row.id, text(row.name, 80)])
    );
    return {
        source: "statuspage",
        components: list
            .filter((row) => row.group !== true)
            .map((row) => component(row, groups.get(row.group_id) ?? ""))
            .filter((row) => row !== null),
        incidents: rows(document.incidents)
            .map((row) =>
                incident(
                    text(row.name, 120),
                    IMPACTS[text(row.impact, 20)] ?? "minor",
                    rows(row.incident_updates).flatMap((update) => {
                        const at = moment(update.display_at ?? update.created_at);
                        const body = text(update.body, 2000);
                        return at && body ? [{ state: state(update.status), body, at }] : [];
                    }),
                    {
                        state: state(row.status),
                        startedAt: moment(row.started_at ?? row.created_at),
                        resolvedAt: moment(row.resolved_at)
                    },
                    rows(row.components).map((entry) => text(entry.name, 80)).filter(Boolean)
                )
            )
            .filter((row) => row !== null)
    };
}

function openstatus(document: Row): PageImport {
    const groups = new Map(
        rows(document.pageComponentGroups).map((row) => [row.id, text(row.name, 80)])
    );
    const list = rows(document.pageComponents).sort(
        (a, b) => Number(a.order ?? 0) - Number(b.order ?? 0)
    );
    const names = new Map(list.map((row) => [row.id, text(row.name, 80)]));
    return {
        source: "openstatus",
        components: list
            .map((row) => component(row, groups.get(row.groupId) ?? ""))
            .filter((row) => row !== null),
        incidents: rows(document.statusReports)
            .map((row) =>
                incident(
                    text(row.title, 120),
                    "minor",
                    rows(row.statusReportUpdates).flatMap((update) => {
                        const at = moment(update.date);
                        const body = text(update.message, 2000);
                        return at && body ? [{ state: state(update.status), body, at }] : [];
                    }),
                    { state: state(row.status), startedAt: null, resolvedAt: null },
                    (Array.isArray(row.pageComponents) ? row.pageComponents : [])
                        .map((id) => names.get(id) ?? "")
                        .filter(Boolean)
                )
            )
            .filter((row) => row !== null)
    };
}

/** A Cachet collection: `{data: [...]}` or the list itself; 3.x keeps the
 *  fields under `attributes`. */
function cachetRows(value: unknown): Row[] {
    return rows(isRow(value) ? value.data : value).map((row) =>
        isRow(row.attributes) ? { id: row.id, ...row.attributes } : row
    );
}

function cachet(document: Row): PageImport {
    // A lone response is told apart by what its rows carry.
    const lone = cachetRows(document);
    const incidentsAlone = lone.some((row) => "message" in row);
    const components = "components" in document ? cachetRows(document.components) : incidentsAlone ? [] : lone;
    const incidents = "incidents" in document ? cachetRows(document.incidents) : incidentsAlone ? lone : [];
    const groups = new Map(
        cachetRows(document.groups).map((row) => [String(row.id), text(row.name, 80)])
    );
    const names = new Map(components.map((row) => [String(row.id), text(row.name, 80)]));
    return {
        source: "cachet",
        components: components
            .map((row) => component(row, groups.get(String(row.group_id)) ?? ""))
            .filter((row) => row !== null),
        incidents: incidents
            .map((row) => {
                // 2.x writes "2020-01-01 10:00:00", in the instance's zone.
                const at = moment(row.occurred_at ?? row.created_at);
                const body = text(row.message, 2000);
                return incident(
                    text(row.name, 120),
                    "minor",
                    at && body ? [{ state: state(row.status), body, at }] : [],
                    { state: state(row.status), startedAt: at, resolvedAt: null },
                    [names.get(String(row.component_id)) ?? ""].filter(Boolean)
                );
            })
            .filter((row) => row !== null)
    };
}

/** Null when the text is not JSON from a page this reads. */
export function parsePageImport(source: string): PageImport | null {
    let document: unknown;
    try {
        document = JSON.parse(source);
    } catch {
        return null;
    }
    if (Array.isArray(document)) document = { data: document };
    if (!isRow(document)) return null;
    const found =
        "pageComponents" in document
            ? openstatus(document)
            : isRow(document.page)
              ? statuspage(document)
              : cachet(document);
    if (found.components.length === 0 && found.incidents.length === 0) return null;
    return {
        ...found,
        components: found.components.slice(0, MAX_IMPORT_COMPONENTS),
        incidents: found.incidents.slice(0, MAX_IMPORT_INCIDENTS)
    };
}
