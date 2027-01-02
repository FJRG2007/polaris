/**
 * What the node picker offers, in groups a reader recognizes: where a thing
 * comes from (Polaris itself, other automations, an installed app) for
 * triggers, and what it is for (logic, timing, data, sending) for steps.
 *
 * Every entry is a node the engine already runs. A preset is one of those
 * nodes with its settings filled in - "the NAS went offline" is the On event
 * trigger listening to the event the NAS watcher sends - so picking it needs
 * no event name typed by hand. Pure, so the tests can walk it.
 */

import * as core from "@polaris/core";

export type CatalogGroupId =
    | "basics"
    | "polaris"
    | "automations"
    | "polar"
    | core.AppEventApp
    | "logic"
    | "timing"
    | "data"
    | "send"
    // An installed app whose manifest declares nodes, steps or events, by its id.
    | (string & {});

export interface CatalogItem {
    /** What the picker hands back: the node type, or `<type>#<preset>`. */
    readonly value: string;
    readonly type: string;
    /** Set on a preset: its key under `picker.presets`. */
    readonly preset?: PresetKey;
    /** Set on a schedule preset: its key under `picker.schedules`. */
    readonly schedule?: SchedulePresetKey;
    /** Set on the website form: the webhook trigger as a form endpoint. */
    readonly form?: true;
    /** Set on a home case offered by name in Basics: its key under `picker.home`. */
    readonly home?: "deviceChange" | "dayNight";
    /** Set on an event an installed app's manifest declares: its name, worded by the manifest. */
    readonly appEvent?: string;
}

export interface CatalogGroup {
    readonly id: CatalogGroupId;
    readonly items: readonly CatalogItem[];
}

/** The events Polaris itself sends, by their key under `picker.presets`. */
export const EVENT_PRESETS = {
    publicIpChanged: { name: "network.public-ip-changed", outcomes: [] },
    nasOffline: { name: "nas.offline", outcomes: [] },
    nasDiskUnhealthy: { name: "nas.disk-unhealthy", outcomes: [] },
    nasDiskTemperature: { name: "nas.disk-temperature", outcomes: [] },
    nasPoolUsage: { name: "nas.pool-usage", outcomes: [] },
    nasPoolUnprotected: { name: "nas.pool-unprotected", outcomes: [] },
    nasBackupFailed: { name: "nas.backup-failed", outcomes: [] },
    nasBackupOverdue: { name: "nas.backup-overdue", outcomes: [] },
    automationFinished: { name: core.AUTOMATION_FINISHED_EVENT, outcomes: [] },
    deploySucceeded: { name: "deploy.succeeded", outcomes: [] },
    deployFailed: { name: "deploy.failed", outcomes: [] },
    taskCreated: { name: "task.created", outcomes: [] },
    taskCompleted: { name: "task.completed", outcomes: [] },
    chatMessage: { name: "chat.message", outcomes: [] },
    mailReceived: { name: "mail.received", outcomes: [] },
    driveFileUploaded: { name: "drive.file-uploaded", outcomes: [] },
    codeMentioned: { name: "code.mentioned", outcomes: [] },
    codeIssueOpened: { name: "code.issue-opened", outcomes: [] },
    codeIssueLabeled: { name: "code.issue-labeled", outcomes: [] },
    codePullRequestOpened: { name: "code.pull-request-opened", outcomes: [] },
    codePullRequestUpdated: { name: "code.pull-request-updated", outcomes: [] },
    codePullRequestMerged: { name: "code.pull-request-merged", outcomes: [] },
    codeReviewRequested: { name: "code.review-requested", outcomes: [] },
    codeReviewSubmitted: { name: "code.review-submitted", outcomes: [] },
    codeChecksFailed: { name: "code.checks-failed", outcomes: [] },
    codePullRequestConflicts: { name: "code.pull-request-conflicts", outcomes: [] },
    codePushed: { name: "code.pushed", outcomes: [] },
    codeWorkflowFailed: { name: "code.workflow-failed", outcomes: [] }
} as const satisfies Record<string, { name: string; outcomes: readonly never[] }>;
export type PresetKey = keyof typeof EVENT_PRESETS;

/**
 * Schedules a reader asks for by name ("every day at eight"), each the
 * schedule trigger with its kind already chosen, so the picker shows them
 * instead of leaving them behind a field inside "On a schedule".
 */
export const SCHEDULE_PRESETS = {
    daily: { kind: "daily", times: ["08:00"], days: [] },
    weekdays: { kind: "daily", times: ["08:00"], days: [1, 2, 3, 4, 5] },
    monthly: { kind: "monthly", days: [1], times: ["08:00"] },
    yearly: { kind: "yearly", dates: [{ month: 1, day: 1 }], times: ["08:00"] },
    once: { kind: "once", at: "" },
    every: { kind: "every", amount: 15, unit: "minutes" }
} as const;
export type SchedulePresetKey = keyof typeof SCHEDULE_PRESETS;

const plain = (type: string): CatalogItem => ({ value: type, type });
const schedule = (key: SchedulePresetKey): CatalogItem => ({
    value: `core.schedule#${key}`,
    type: "core.schedule",
    schedule: key
});
/** The webhook trigger set up as a website form's endpoint. */
export const WEBSITE_FORM_VALUE = "core.webhook#form";
const websiteForm: CatalogItem = { value: WEBSITE_FORM_VALUE, type: "core.webhook", form: true };
/** The home cases people look for first, offered in Basics where Places is here. */
const HOME_DEVICE: CatalogItem = {
    value: "home.trigger.change#device",
    type: "home.trigger.change",
    home: "deviceChange"
};
const HOME_DAY_NIGHT: CatalogItem = {
    value: "home.condition.check#dayNight",
    type: "home.condition.check",
    home: "dayNight"
};

/** After sunset and before sunrise: the night, as the sun condition reads it. */
function nightConditions() {
    const night = {
        id: core.automationNodeId(),
        kind: "sun",
        after: { event: "sunset" },
        before: { event: "sunrise" }
    };
    const group = { id: core.automationNodeId(), match: "all", items: [night] };
    return { match: "all", groups: [group] };
}

/** How an app's manifest names one of its events: `<app id>.<event>`. */
const APP_EVENT_NAME = /^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/;
const appEvent = (name: string): CatalogItem => ({
    value: `core.onEvent#${name}`,
    type: "core.onEvent",
    appEvent: name
});
const preset = (key: PresetKey): CatalogItem => ({
    value: `core.onEvent#${key}`,
    type: "core.onEvent",
    preset: key
});

/** Each app's events, in the order its group lists them. */
const APP_EVENT_PRESETS: Readonly<Record<core.AppEventApp, readonly PresetKey[]>> = {
    deploy: ["deploySucceeded", "deployFailed"],
    chat: ["chatMessage"],
    tasks: ["taskCreated", "taskCompleted"],
    mail: ["mailReceived"],
    drive: ["driveFileUploaded"],
    code: [
        "codePullRequestOpened",
        "codePullRequestUpdated",
        "codePullRequestMerged",
        "codePullRequestConflicts",
        "codeReviewRequested",
        "codeReviewSubmitted",
        "codeChecksFailed",
        "codeIssueOpened",
        "codeIssueLabeled",
        "codeMentioned",
        "codePushed",
        "codeWorkflowFailed"
    ]
};

/** Polaris's own steps that belong to one of its parts, in the order its group lists them. */
const APP_STEPS: Readonly<Record<string, readonly string[]>> = {
    deploy: ["core.redeploy"],
    code: ["core.agentWork"]
};

/**
 * The groups the picker shows. `triggers` is false where only a step fits
 * (inserting on a connection), `steps` false where only a trigger does (the
 * list's triggers); `apps` are the installed apps that bring nodes or send events.
 */
export function catalogGroups(options: {
    readonly triggers: boolean;
    readonly steps?: boolean;
    readonly apps: readonly string[];
    /** The steps installed apps declare in their manifests, offered under each app. */
    readonly appSteps?: readonly { readonly app: string; readonly type: string }[];
    /** The events installed apps declare in their manifests, offered as triggers under each app. */
    readonly appEvents?: readonly { readonly app: string; readonly name: string }[];
    /**
     * The nodes apps' extensions run, as their manifests declare them
     * (`automationNodes`); by default every one the registry holds. Only those
     * of an app in `apps` are offered.
     */
    readonly appNodes?: readonly Pick<core.RegisteredAppNode, "app" | "type" | "kind">[];
}): CatalogGroup[] {
    const nodes = (options.appNodes ?? core.appNodesOf(options.apps)).filter((node) =>
        options.apps.includes(node.app)
    );
    const nodeGroups = (triggers: boolean): CatalogGroup[] =>
        nodes
            .filter((node) => (node.kind === "trigger") === triggers)
            .map((node) => ({ id: node.app, items: [plain(node.type)] }));
    const groups: CatalogGroup[] = [];
    const offers = (item: CatalogItem) => nodes.some((node) => node.type === item.type);
    if (options.triggers) {
        groups.push(
            {
                id: "basics",
                items: [
                    plain("core.manual"),
                    ...[HOME_DEVICE].filter(offers),
                    plain("core.schedule"),
                    ...(Object.keys(SCHEDULE_PRESETS) as SchedulePresetKey[]).map(schedule),
                    plain("core.webhook"),
                    websiteForm
                ]
            },
            {
                id: "polaris",
                items: [
                    plain("core.connectivity"),
                    plain("core.alertIn"),
                    plain("core.threshold"),
                    preset("publicIpChanged"),
                    preset("nasOffline"),
                    preset("nasDiskUnhealthy"),
                    preset("nasDiskTemperature"),
                    preset("nasPoolUsage"),
                    preset("nasPoolUnprotected"),
                    preset("nasBackupFailed"),
                    preset("nasBackupOverdue")
                ]
            },
            {
                id: "automations",
                items: [
                    preset("automationFinished"),
                    plain("core.failed"),
                    plain("core.onEvent"),
                    plain("core.called")
                ]
            }
        );
        // The triggers installed apps' extensions run, under each app.
        groups.push(...nodeGroups(true));
        // An app's events only where the app is here to send them.
        for (const app of core.APP_EVENT_APPS)
            if (options.apps.includes(app))
                groups.push({ id: app, items: APP_EVENT_PRESETS[app].map(preset) });
        // The events installed apps declare in their manifests, under each app.
        for (const event of options.appEvents ?? [])
            groups.push({ id: event.app, items: [appEvent(event.name)] });
    }
    if (options.steps === false) return mergeSame(groups);
    if (offers(HOME_DAY_NIGHT)) groups.push({ id: "basics", items: [HOME_DAY_NIGHT] });
    groups.push(
        {
            id: "logic",
            items: [
                "core.if",
                "core.switch",
                "core.parallel",
                "core.join",
                "core.forEach",
                "core.repeat",
                "core.try",
                "core.stop"
            ].map(plain)
        },
        { id: "timing", items: ["core.wait", "core.waitEvent", "core.waitCondition"].map(plain) },
        { id: "data", items: ["core.set", "core.code", "core.askAgent", "core.answer"].map(plain) },
        {
            id: "send",
            items: [
                "core.notify",
                "core.alertNotify",
                "core.alert",
                "core.message",
                "core.chat",
                "core.http"
            ].map(plain)
        },
        // Every package action is one step: its action is searched inside the step, not listed here.
        {
            id: "integrations",
            items: ["core.package"].map(plain)
        },
        // Polar's own steps: write, run an agent, decide, extract.
        {
            id: "polar",
            items: ["core.aiWrite", "core.aiAgent", "core.aiDecide", "core.aiExtract"].map(plain)
        },
        // Steps that reach other automations; merged into the triggers' group of that name.
        { id: "automations", items: ["core.run", "core.announce"].map(plain) }
    );
    // The conditions and actions installed apps' extensions run, under each app.
    groups.push(...nodeGroups(false));
    // An app's steps only where the app is here to do them; merged into its events' group.
    for (const [app, steps] of Object.entries(APP_STEPS)) {
        if (options.apps.includes(app)) groups.push({ id: app, items: steps.map(plain) });
    }
    // The steps installed apps declare in their manifests, under each app.
    for (const step of options.appSteps ?? [])
        groups.push({ id: step.app, items: [plain(step.type)] });
    return mergeSame(groups);
}

/** Two groups of one id (an app's triggers and steps) shown as one. */
function mergeSame(groups: CatalogGroup[]): CatalogGroup[] {
    const out: CatalogGroup[] = [];
    for (const group of groups) {
        const seen = out.find((entry) => entry.id === group.id);
        if (seen) out[out.indexOf(seen)] = { id: group.id, items: [...seen.items, ...group.items] };
        else out.push(group);
    }
    return out;
}

/**
 * The node type and its starting settings for a picked value; null when it names nothing known.
 * A "once" schedule starts at the next whole hour of `now` on this device's
 * clock, so it is not already in the past when it lands on the canvas.
 */
export function pickedNode(
    value: string,
    now: Date = new Date()
): { type: string; config?: unknown } | null {
    const [type, key] = value.split("#", 2) as [string, string | undefined];
    if (key === undefined) return { type };
    if (value === WEBSITE_FORM_VALUE) return { type, config: core.newWebsiteFormConfig() };
    if (value === HOME_DEVICE.value) return { type };
    if (value === HOME_DAY_NIGHT.value) return { type, config: nightConditions() };
    if (type === "core.schedule") {
        if (!Object.hasOwn(SCHEDULE_PRESETS, key)) return null;
        const preset = SCHEDULE_PRESETS[key as SchedulePresetKey];
        return {
            type,
            config:
                preset.kind === "once"
                    ? { kind: "once", at: nextWholeHour(now) }
                    : structuredClone(preset)
        };
    }
    if (type !== "core.onEvent") return null;
    // An app's own event, by the name its manifest gives it.
    if (APP_EVENT_NAME.test(key)) return { type, config: { name: key, outcomes: [] } };
    const config = Object.hasOwn(EVENT_PRESETS, key) ? EVENT_PRESETS[key as PresetKey] : null;
    return config ? { type, config: { ...config, outcomes: [] } } : null;
}

/** `YYYY-MM-DDTHH:00` of the hour after `now`, on this device's clock. */
function nextWholeHour(now: Date): string {
    const at = new Date(now.getTime() + 3_600_000);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:00`;
}

/** Whether a picked type starts an automation. */
export function isTriggerType(type: string): boolean {
    return core.nodeRole(type) === "trigger";
}

/**
 * Words somebody types for a node that its name does not hold, in both
 * languages at once: a reader on one language still finds a thing by the
 * other's word. Only for the search; never shown. Keyed by node type or by
 * the picked value of a preset (`core.onEvent#<key>`, `core.schedule#<key>`).
 */
export const SEARCH_WORDS: Readonly<Record<string, string>> = {
    "home.trigger.change#device":
        "door open close window contact motion movement button press switch light sensor turn on puerta abre abrir cerrar ventana contacto movimiento boton pulsador interruptor luz luces encender",
    "home.condition.check#dayNight":
        "day night sun sunset sunrise dark daylight condition only if dia noche sol anochecer atardecer amanecer oscuro condicion solo si",
    "home.trigger.sun": "night day sunset sunrise noche dia anochecer atardecer amanecer",
    "core.manual": "button click start now by hand boton pulsar iniciar ahora a mano",
    "core.schedule":
        "timer cron clock time every day hour temporizador reloj hora cada dia programar",
    "core.webhook": "url endpoint http call api request llamada peticion enlace",
    "core.connectivity":
        "internet wifi offline online outage line down connection router red conexion caida corte linea",
    "core.alertIn": "alert monitor ntfy gotify alarm incoming alerta alarma entrante recibir",
    "core.threshold":
        "sensor reading temperature limit above below value lectura temperatura limite umbral valor",
    "core.onEvent": "event announce listen evento anuncio escuchar",
    "core.called": "subroutine function reuse subrutina funcion reutilizar",
    "core.failed": "error failure broke fallo error roto",
    "core.if": "condition check else otherwise condicion comprobar si no",
    "core.switch": "case route branch menu caso rama elegir",
    "core.parallel": "together split simultaneous juntos dividir simultaneo",
    "core.join": "merge combine wait all unir combinar esperar todos",
    "core.forEach": "loop list each item iterate bucle lista cada elemento",
    "core.repeat": "loop times again bucle veces otra vez",
    "core.try": "catch error handle failure capturar error manejar fallo",
    "core.stop": "end finish exit cancel terminar fin salir cancelar",
    "core.wait": "delay pause sleep minutes hours retraso pausa dormir minutos horas esperar",
    "core.waitEvent": "pause announcement until pausa anuncio hasta",
    "core.waitCondition": "pause until true poll pausa hasta cumplir",
    "core.set": "variable value save store valor guardar",
    "core.code": "javascript script function program funcion programa",
    "core.askAgent": "ai assistant polar agent ia asistente agente",
    "core.answer": "return reply respond result devolver respuesta resultado",
    "core.notify":
        "notification push bell alert message me notificacion campana aviso mensaje avisar",
    "core.alertNotify": "notification severity priority push notificacion gravedad prioridad aviso",
    "core.alert": "forward relay post alert reenviar alerta enviar",
    "core.message": "slack discord channel webhook post canal mensaje publicar",
    "core.chat": "message talk conversation slack discord telegram mensaje conversacion hablar",
    "core.http": "api request get post fetch url web call peticion llamar descargar",
    "core.package": "github slack discord telegram email mail integration app integracion correo",
    "core.aiWrite": "ai gpt draft text generate write ia borrador texto generar escribir",
    "core.aiAgent": "ai assistant task research ia asistente tarea investigar",
    "core.aiDecide": "ai choose classify decide ia elegir clasificar decidir",
    "core.aiExtract": "ai parse fields read text ia leer campos extraer texto",
    "core.run": "call another automation subroutine llamar otra automatizacion",
    "core.announce": "broadcast tell event others anunciar avisar evento otras",
    "core.redeploy": "restart deploy service server release reiniciar desplegar servicio servidor",
    "core.agentWork": "code ai repository pull request codigo ia repositorio",
    "core.onEvent#publicIpChanged": "ip address internet router dynamic dns direccion cambio",
    "core.onEvent#nasOffline": "storage server down disk nas almacenamiento servidor caido disco",
    "core.onEvent#nasDiskUnhealthy": "failed storage disk failing smart nas disco fallo salud",
    "core.onEvent#nasDiskTemperature":
        "storage disk hot temperature nas disco caliente temperatura",
    "core.onEvent#nasPoolUsage": "storage space full disk nas espacio lleno disco",
    "core.onEvent#nasPoolUnprotected": "storage raid redundancy nas redundancia",
    "core.onEvent#nasBackupFailed": "failed failure backup storage nas copia seguridad fallo",
    "core.onEvent#nasBackupOverdue": "backup storage nas late copia seguridad retraso",
    "core.onEvent#automationFinished": "done complete result terminada resultado",
    "core.onEvent#deploySucceeded":
        "deploy succeeded release published ok service publicado despliegue servicio",
    "core.onEvent#deployFailed":
        "deploy failed failure release error broke service fallo despliegue servicio",
    "core.onEvent#taskCreated": "todo new nueva tarea pendiente",
    "core.onEvent#taskCompleted": "todo done finished tarea hecha terminada",
    "core.onEvent#chatMessage": "message talk conversation mensaje conversacion",
    "core.onEvent#mailReceived": "email inbox message correo bandeja mensaje recibir llega",
    "core.onEvent#driveFileUploaded": "file document upload new archivo documento subida nuevo",
    "core.onEvent#codeMentioned": "mention agent github menciona agente",
    "core.onEvent#codeIssueOpened": "bug ticket github incidencia",
    "core.onEvent#codeIssueLabeled": "bug ticket tag github etiqueta incidencia",
    "core.onEvent#codePullRequestOpened": "pr merge request github propuesta cambio",
    "core.onEvent#codePullRequestUpdated": "pr merge request github propuesta cambio actualizada",
    "core.onEvent#codePullRequestMerged": "pr merge request github fusionada",
    "core.onEvent#codePullRequestConflicts": "pr merge conflict github conflicto fusion",
    "core.onEvent#codeReviewRequested": "pr review github revision pedida",
    "core.onEvent#codeReviewSubmitted": "pr review github revision enviada",
    "core.onEvent#codePushed": "push commit branch github subir rama",
    "core.onEvent#codeWorkflowFailed": "workflow action failed github flujo fallo",
    "core.onEvent#codeChecksFailed": "failed failure ci build tests pipeline github fallo pruebas",
    "core.schedule#daily": "every day morning evening cada dia manana noche hora",
    "core.schedule#weekdays": "monday friday workday week lunes viernes laborable semana",
    "core.schedule#monthly": "month first last day mes primero ultimo dia",
    "core.schedule#yearly": "year birthday anniversary annual ano cumpleanos aniversario anual",
    "core.schedule#once": "date later one time fecha una vez luego",
    "core.schedule#every": "interval repeat minutes hours intervalo repetir minutos horas",
    "core.webhook#form": "website form contact submit formulario web contacto enviar"
};

/** What a search can match on a catalog item beyond its name: both languages' synonyms. */
export function searchWords(item: Pick<CatalogItem, "value" | "type">): string {
    return SEARCH_WORDS[item.value] ?? SEARCH_WORDS[item.type] ?? "";
}

/**
 * An app's label as the picker shows it under the app's own heading: without
 * the "<App>: " its manifest puts in front so the canvas can tell apps apart,
 * and starting with a capital. Another prefix is part of the name and stays.
 */
export function plainAppLabel(label: string, appName: string | undefined): string {
    const at = label.indexOf(": ");
    if (at < 1 || !appName) return label;
    const fold = (text: string) => text.trim().toLowerCase();
    const prefix = fold(label.slice(0, at));
    const app = fold(appName);
    if (prefix !== app && !app.startsWith(prefix) && !prefix.startsWith(app)) return label;
    const rest = label.slice(at + 2).trim();
    return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : label;
}
