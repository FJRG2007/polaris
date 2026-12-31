"use client";

/**
 * Cloud accounts as AI providers: Amazon Bedrock, Azure OpenAI, Google Vertex
 * AI, Snowflake Cortex, Databricks and the rest. Each takes more than one value, so it
 * has a form of its own instead of the key field; what it ends with is an
 * ordinary key row in the table below. The form checks itself against the
 * schema the server parses with (`cloud-credentials.ts`).
 */

import { useRouter } from "next/navigation";
import { ExternalLink, Loader2 } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    SegmentedControl,
    Select
} from "@polaris/ui";
import { runAction } from "@/lib/run-action";
import { CodeEditor } from "@/components/json-view";
import { IntegrationLogo } from "@/components/logos";
import { useHubFlow, type ConnectionOption } from "./connection-hub";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import {
    cloudCredentialSchema,
    WATSONX_REGIONS,
    isCloudProvider,
    mergeCloudDraft,
    type CloudProvider
} from "@/lib/agents/cloud-credentials";
import type { CloudEditRead, CloudEditResult } from "@/lib/agents/model-key-actions";
import type * as cloudActions from "@/app/(app)/polar/settings/providers/cloud-actions";
import type { CloudAddResult } from "@/lib/agents/connection-actions";
import { openLink } from "@/lib/open-link";

const CLOUDS: readonly { provider: CloudProvider; name: string }[] = [
    { provider: "amazon-bedrock", name: "Amazon Bedrock" }, // i18n-ignore: product name
    { provider: "azure", name: "Azure OpenAI" }, // i18n-ignore: product name
    { provider: "google-vertex", name: "Google Vertex AI" }, // i18n-ignore: product name
    { provider: "snowflake-cortex", name: "Snowflake Cortex" }, // i18n-ignore: product name
    { provider: "digitalocean", name: "DigitalOcean" }, // i18n-ignore: product name
    { provider: "databricks", name: "Databricks" }, // i18n-ignore: product name
    { provider: "watsonx", name: "IBM watsonx.ai" }, // i18n-ignore: product name
    { provider: "cloudflare-ai-gateway", name: "Cloudflare AI Gateway" }, // i18n-ignore: product name
    { provider: "sap-ai-core", name: "SAP AI Core" }, // i18n-ignore: product name
    { provider: "neon", name: "Neon AI Gateway" }, // i18n-ignore: product name
    { provider: "infomaniak", name: "Infomaniak" } // i18n-ignore: product name
];

type FieldKind = "text" | "secret" | "long" | "choice";
type MethodKey =
    | "keys"
    | "api-key"
    | "key"
    | "entra"
    | "service-account"
    | "service-principal"
    | "service-key"
    | "pat"
    | "oauth";
type FieldKey =
    | "accessKeyId"
    | "secretAccessKey"
    | "sessionToken"
    | "region"
    | "apiKey"
    | "endpoint"
    | "deployments"
    | "tenantId"
    | "clientId"
    | "clientSecret"
    | "serviceAccount"
    | "project"
    | "location"
    | "account"
    | "token"
    | "host"
    | "ibmRegion"
    | "projectId"
    | "accountId"
    | "gatewayId"
    | "serviceKey"
    | "resourceGroup"
    | "gatewayHost"
    | "productId";
interface Field {
    key: FieldKey;
    kind: FieldKind;
    optional?: boolean;
    placeholder?: string;
    options?: readonly { value: string; label: string }[];
}

/** IBM's regions by the city each is in (cloud.ibm.com/apidocs/watsonx-ai). */
const IBM_CITIES: Record<(typeof WATSONX_REGIONS)[number], string> = {
    "us-south": "Dallas", // i18n-ignore: place name
    "eu-de": "Frankfurt", // i18n-ignore: place name
    "eu-gb": "London", // i18n-ignore: place name
    "jp-tok": "Tokyo", // i18n-ignore: place name
    "au-syd": "Sydney", // i18n-ignore: place name
    "ca-tor": "Toronto" // i18n-ignore: place name
};

/** Each provider's ways in, and the fields each one asks for. */
const METHODS: Record<CloudProvider, Partial<Record<MethodKey, readonly Field[]>>> = {
    "amazon-bedrock": {
        keys: [
            { key: "accessKeyId", kind: "text", placeholder: "AKIA..." }, // i18n-ignore: format
            { key: "secretAccessKey", kind: "secret" },
            { key: "sessionToken", kind: "secret", optional: true },
            { key: "region", kind: "text", placeholder: "us-east-1" } // i18n-ignore: example value
        ],
        "api-key": [
            { key: "apiKey", kind: "secret" },
            { key: "region", kind: "text", placeholder: "us-east-1" } // i18n-ignore: example value
        ]
    },
    azure: {
        key: [
            { key: "endpoint", kind: "text", placeholder: "https://my-resource.openai.azure.com" }, // i18n-ignore: example
            { key: "apiKey", kind: "secret" },
            { key: "deployments", kind: "text", optional: true }
        ],
        entra: [
            { key: "endpoint", kind: "text", placeholder: "https://my-resource.openai.azure.com" }, // i18n-ignore: example
            { key: "tenantId", kind: "text" },
            { key: "clientId", kind: "text" },
            { key: "clientSecret", kind: "secret" },
            { key: "deployments", kind: "text", optional: true }
        ]
    },
    "google-vertex": {
        "service-account": [
            { key: "serviceAccount", kind: "long" },
            { key: "project", kind: "text" },
            { key: "location", kind: "text", placeholder: "global" } // i18n-ignore: example value
        ]
    },
    "snowflake-cortex": {
        pat: [
            { key: "account", kind: "text", placeholder: "myorg-myaccount" }, // i18n-ignore: example value
            { key: "token", kind: "secret" }
        ]
    },
    digitalocean: {
        oauth: [],
        key: [{ key: "token", kind: "secret" }]
    },
    databricks: {
        pat: [
            { key: "host", kind: "text", placeholder: "https://my-workspace.cloud.databricks.com" }, // i18n-ignore: example
            { key: "token", kind: "secret" }
        ],
        "service-principal": [
            { key: "host", kind: "text", placeholder: "https://my-workspace.cloud.databricks.com" }, // i18n-ignore: example
            { key: "clientId", kind: "text" },
            { key: "clientSecret", kind: "secret" }
        ]
    },
    watsonx: {
        key: [
            { key: "apiKey", kind: "secret" },
            { key: "projectId", kind: "text" },
            {
                key: "ibmRegion",
                kind: "choice",
                options: WATSONX_REGIONS.map((region) => ({ value: region, label: `${IBM_CITIES[region]} (${region})` }))
            }
        ]
    },
    "cloudflare-ai-gateway": {
        pat: [
            { key: "accountId", kind: "text" },
            { key: "gatewayId", kind: "text", placeholder: "default" }, // i18n-ignore: example value
            { key: "token", kind: "secret" }
        ]
    },
    "sap-ai-core": {
        "service-key": [
            { key: "serviceKey", kind: "long" },
            { key: "resourceGroup", kind: "text", optional: true, placeholder: "default" } // i18n-ignore: example value
        ]
    },
    neon: {
        pat: [
            { key: "gatewayHost", kind: "text", placeholder: "https://br-example-api.ai.us-east-2.aws.neon.tech" }, // i18n-ignore: example
            { key: "token", kind: "secret" }
        ]
    },
    infomaniak: {
        pat: [
            { key: "productId", kind: "text", placeholder: "100000" }, // i18n-ignore: example value
            { key: "token", kind: "secret" }
        ]
    }
};

const DOCS: Record<CloudProvider, string> = {
    "amazon-bedrock": "https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html",
    azure: "https://learn.microsoft.com/en-us/azure/ai-foundry/openai/reference",
    "google-vertex": "https://cloud.google.com/iam/docs/keys-create-delete",
    "snowflake-cortex": "https://docs.snowflake.com/en/user-guide/programmatic-access-tokens",
    digitalocean: "https://docs.digitalocean.com/products/gradient-ai-platform/how-to/use-serverless-inference/",
    databricks: "https://docs.databricks.com/aws/en/dev-tools/auth/oauth-m2m",
    watsonx: "https://cloud.ibm.com/apidocs/watsonx-ai",
    "cloudflare-ai-gateway": "https://developers.cloudflare.com/ai-gateway/usage/rest-api/",
    "sap-ai-core": "https://help.sap.com/docs/sap-ai-core",
    neon: "https://neon.com/docs/ai-gateway/get-started",
    infomaniak: "https://developer.infomaniak.com/docs/api"
};

/** The request body a form's values make, before the schema sees it. */
export function payloadOf(provider: CloudProvider, method: MethodKey, values: Record<string, string>): unknown {
    const body: Record<string, unknown> = { provider, method };
    for (const field of METHODS[provider][method] ?? []) {
        const value = values[field.key] ?? "";
        if (field.key === "deployments") {
            body.deployments = value
                .split(/[\s,]+/)
                .map((entry) => entry.trim())
                .filter(Boolean);
        } else if (field.kind === "long") {
            try {
                body[field.key] = JSON.parse(value);
            } catch {
                body[field.key] = null;
            }
        } else if (!(field.optional && value.trim() === "")) {
            body[field.key] = value;
        }
    }
    return body;
}

/** What Add connection lists for these: one cloud account each. */
const CLOUD_OPTIONS: readonly ConnectionOption[] = CLOUDS.map((cloud) => ({
    method: "cloud",
    slug: cloud.provider,
    name: cloud.name,
    vendor: cloud.name
}));

/** The server actions a cloud account is added through: an account's own, or
 *  the deployment's on Management. */
export interface CloudAccountActions {
    addCloudAccountAction: typeof cloudActions.addCloudAccountAction;
    startDigitaloceanLoginAction: typeof cloudActions.startDigitaloceanLoginAction;
    finishDigitaloceanLoginAction: typeof cloudActions.finishDigitaloceanLoginAction;
}

const CloudAccountActionsContext = createContext<CloudAccountActions | null>(null);

function useCloudAccountActions(): CloudAccountActions {
    const actions = useContext(CloudAccountActionsContext);
    if (!actions) throw new Error("CloudAccounts draws its parts");
    return actions;
}

export function CloudAccounts({ actions }: { actions: CloudAccountActions }) {
    return (
        <CloudAccountActionsContext.Provider value={actions}>
            <CloudAccountsBody />
        </CloudAccountActionsContext.Provider>
    );
}

function CloudAccountsBody() {
    const t = useTranslations("account");
    const [open, setOpen] = useState<CloudProvider | null>(null);
    // Inside a connection hub, Add connection opens these and the card goes.
    const inHub = useHubFlow(
        "cloud",
        (slug) => {
            const cloud = CLOUDS.find((one) => one.provider === slug);
            if (cloud) setOpen(cloud.provider);
        },
        CLOUD_OPTIONS
    );
    const dialog = open ? (
        <CloudDialog
            provider={open}
            name={CLOUDS.find((cloud) => cloud.provider === open)?.name ?? open}
            onClose={() => setOpen(null)}
        />
    ) : null;
    if (inHub) return dialog;
    return (
        <Card>
            <CardHeader>
                <CardTitle>{t("aiKeys.cloud.title")}</CardTitle>
                <p className="text-muted-foreground text-xs">{t("aiKeys.cloud.hint")}</p>
            </CardHeader>
            <CardBody className="flex flex-wrap gap-2">
                {CLOUDS.map((cloud) => (
                    <Button key={cloud.provider} size="sm" variant="outline" onClick={() => setOpen(cloud.provider)}>
                        <IntegrationLogo slug={cloud.provider} name={cloud.name} className="size-4 shrink-0" />
                        <span className="min-w-0 truncate">{t("aiKeys.cloud.add", { name: cloud.name })}</span>
                    </Button>
                ))}
            </CardBody>
            {dialog}
        </Card>
    );
}

function CloudDialog({ provider, name, onClose }: { provider: CloudProvider; name: string; onClose: () => void }) {
    const { addCloudAccountAction, startDigitaloceanLoginAction, finishDigitaloceanLoginAction } = useCloudAccountActions();
    const t = useTranslations("account");
    const router = useRouter();
    const [method, setMethod] = useState(methodsOf(provider)[0]!);
    const [values, set] = useCloudValues(DEFAULT_VALUES, () => setFailure(null));
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const [login, setLogin] = useState<{ id: string; url: string } | null>(null);
    const oauth = provider === "digitalocean" && method === "oauth";

    const parsed = useMemo(
        () => cloudCredentialSchema.safeParse(payloadOf(provider, method, values)),
        [provider, method, values]
    );
    const invalid = invalidFields(parsed, values);

    const finish = (result: CloudAddResult | null) => {
        setBusy(false);
        if (!result) return;
        if (result.ok) {
            router.refresh();
            onClose();
            return;
        }
        setFailure(failureText(result.reason));
    };

    const failureText = (reason: string) => cloudFailureText(t, reason, name);

    const submit = () => {
        if (busy) return;
        if (oauth) {
            if (!login) return;
            setBusy(true);
            void runAction(
                () => finishDigitaloceanLoginAction({ id: login.id, pasted: values.pasted ?? "" }),
                setFailure
            ).then(finish);
            return;
        }
        if (!parsed.success) return;
        setBusy(true);
        void runAction(() => addCloudAccountAction(parsed.data), setFailure).then(finish);
    };

    const startLogin = () => {
        setFailure(null);
        void runAction(() => startDigitaloceanLoginAction(), setFailure).then((started) => {
            if (!started) return;
            setLogin(started);
            openLink(started.url);
        });
    };

    const ready = oauth ? Boolean(login && (values.pasted ?? "").trim()) : parsed.success;

    return (
        <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("aiKeys.cloud.add", { name })}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <CloudFields
                        provider={provider}
                        method={method}
                        onMethod={(next) => {
                            setMethod(next);
                            setFailure(null);
                        }}
                        values={values}
                        set={set}
                        invalid={invalid}
                    >
                        {oauth ? (
                            <div className="flex min-w-0 flex-col gap-2">
                                <p className="text-muted-foreground text-xs">{t("aiKeys.cloud.digitalocean.steps")}</p>
                                <Button size="sm" variant="outline" className="self-start" onClick={startLogin}>
                                    {login ? t("aiKeys.cloud.digitalocean.again") : t("aiKeys.cloud.digitalocean.open")}
                                </Button>
                                {login ? (
                                    <label className="flex min-w-0 flex-col gap-1 text-sm">
                                        <span>{t("aiKeys.cloud.digitalocean.paste")} *</span>
                                        <Input
                                            value={values.pasted ?? ""}
                                            onChange={(event) => set("pasted", event.target.value)}
                                            placeholder="http://localhost:1456/auth/callback#access_token=..." // i18n-ignore: address
                                        />
                                    </label>
                                ) : null}
                            </div>
                        ) : null}
                    </CloudFields>
                    {failure ? <p className="text-danger text-sm">{failure}</p> : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {t("aiKeys.cloud.cancel")}
                    </Button>
                    <Button onClick={submit} aria-disabled={!ready || busy} disabled={busy}>
                        {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                        {t("aiKeys.cloud.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
const DEFAULT_VALUES: Record<string, string> = { location: "global", ibmRegion: "us-south" }; // i18n-ignore: value

function methodsOf(provider: CloudProvider): MethodKey[] {
    return Object.keys(METHODS[provider]) as MethodKey[];
}

/** The form's text values, and the one setter. A service account names its
 *  project, offered until one is typed. */
function useCloudValues(initial: Record<string, string>, onChange?: () => void) {
    const [values, setValues] = useState(initial);
    const set = (key: string, value: string) => {
        onChange?.();
        setValues((current) => {
            const next = { ...current, [key]: value };
            if (key === "serviceAccount" && !current.project) {
                try {
                    const project = (JSON.parse(value) as { project_id?: unknown; }).project_id;
                    if (typeof project === "string") next.project = project;
                } catch {
                    // Not JSON yet.
                }
            }
            return next;
        });
    };
    return [values, set, setValues] as const;
}

/** Fields that hold something the schema refuses; an empty one is only incomplete. */
function invalidFields(parsed: ReturnType<typeof cloudCredentialSchema.safeParse>, values: Record<string, string>) {
    return new Set(
        parsed.success
            ? []
            : parsed.error.issues
                  .map((issue) => String(issue.path[0] ?? ""))
                  .filter((key) => (values[key] ?? "").trim() !== "")
    );
}

function cloudFailureText(t: ReturnType<typeof useTranslations>, reason: string, name: string): string {
    switch (reason) {
        case "refused":
            return t("aiKeys.cloud.refused", { name });
        case "no-deployments":
            return t("aiKeys.cloud.noDeployments");
        case "no-orchestration":
            return t("aiKeys.cloud.noOrchestration");
        case "bad-paste":
            return t("aiKeys.cloud.badPaste");
        case "denied":
            return t("aiKeys.cloud.denied");
        case "gone":
            return t("aiKeys.cloud.gone");
        case "invalid":
            return t("aiKeys.cloud.invalid");
        default:
            return t("aiKeys.cloud.unreachable", { name });
    }
}

/** The method choice, what the provider is about and the fields of the chosen
 *  method: the same in the Add dialog and in a key's edit. `kept` names secrets
 *  the key already holds, which may be left blank. */
export function CloudFields({
    provider,
    method,
    onMethod,
    values,
    set,
    invalid,
    kept,
    skip,
    children
}: {
    provider: CloudProvider;
    method: MethodKey;
    onMethod: (method: MethodKey) => void;
    values: Record<string, string>;
    set: (key: string, value: string) => void;
    invalid: Set<string>;
    kept?: ReadonlySet<string>;
    /** Methods not offered here (a sign-in cannot be redone from a form). */
    skip?: readonly MethodKey[];
    /** Drawn between the provider's blurb and its fields. */
    children?: ReactNode;
}) {
    const t = useTranslations("account");
    const methods = methodsOf(provider).filter((one) => !skip?.includes(one));
    const fields = METHODS[provider][method] ?? [];
    const [choose, chooser] = useChooseFiles();
    const loadFile = async () => {
        const [file] = await choose({ accept: "application/json,.json" });
        if (!file || file.size > 64 * 1024) return;
        const target = fields.find((field) => field.kind === "long");
        if (target) void file.text().then((content) => set(target.key, content));
    };
    return (
        <>
            {methods.length > 1 ? (
                <SegmentedControl
                    aria-label={t("aiKeys.cloud.method")}
                    value={method}
                    onValueChange={onMethod}
                    options={methods.map((value) => ({ value, label: t(`aiKeys.cloud.methods.${value}`) }))}
                />
            ) : null}
            <p className="text-muted-foreground text-xs">
                {t(`aiKeys.cloud.about.${provider}`)}{" "}
                <a
                    className="inline-flex items-center gap-1 underline"
                    href={DOCS[provider]}
                    target="_blank"
                    rel="noreferrer noopener"
                >
                    {t("aiKeys.cloud.docs")}
                    <ExternalLink className="size-3 shrink-0" />
                </a>
            </p>
            {children}
            {fields.map((field) => {
                const holds = (field.kind === "secret" || field.kind === "long") && (kept?.has(field.key) ?? false);
                return (
                    <label key={field.key} className="flex min-w-0 flex-col gap-1 text-sm">
                        <span className="min-w-0">
                            {t(`aiKeys.cloud.fields.${field.key}`)}
                            {field.optional ? ` (${t("aiKeys.cloud.optional")})` : holds ? "" : " *"}
                        </span>
                        {field.kind === "long" ? (
                            <>
                                <CodeEditor
                                    language="json"
                                    value={values[field.key] ?? ""}
                                    onChange={(next) => set(field.key, next)}
                                    invalid={invalid.has(field.key)}
                                    placeholder={
                                        holds ? t("aiKeys.cloud.keepStored") : t("aiKeys.cloud.serviceAccountPlaceholder")
                                    }
                                    className="max-h-72"
                                />
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="self-start"
                                    onClick={() => void loadFile()}
                                >
                                    {t("aiKeys.cloud.chooseFile")}
                                </Button>
                                {chooser}
                            </>
                        ) : field.options ? (
                            <Select
                                aria-label={t(`aiKeys.cloud.fields.${field.key}`)}
                                value={values[field.key] ?? ""}
                                onValueChange={(next) => set(field.key, next)}
                                options={[...field.options]}
                            />
                        ) : (
                            <Input
                                type={field.kind === "secret" ? "password" : "text"}
                                autoComplete="off"
                                value={values[field.key] ?? ""}
                                onChange={(event) => set(field.key, event.target.value)}
                                aria-invalid={invalid.has(field.key) || undefined}
                                placeholder={holds ? t("aiKeys.cloud.keepStored") : field.placeholder}
                            />
                        )}
                        {field.key === "deployments" ? (
                            <span className="text-muted-foreground text-xs">{t("aiKeys.cloud.deploymentsHint")}</span>
                        ) : null}
                        {invalid.has(field.key) ? (
                            <span className="text-danger text-xs">{t(`aiKeys.cloud.fieldInvalid.${field.key}`)}</span>
                        ) : null}
                    </label>
                );
            })}
        </>
    );
}

/** Stands in for a stored service account while the form is checked: the
 *  schema only needs to see that one is there. */
const KEPT_SERVICE_ACCOUNT = {
    type: "service_account",
    project_id: "kept-project",
    private_key: "PRIVATE KEY", // i18n-ignore: stand-in
    client_email: "kept@kept.example"
};

const KEPT_SERVICE_KEY = {
    clientid: "kept",
    clientsecret: "kept",
    url: "https://kept.authentication.sap.hana.ondemand.com",
    serviceurls: { AI_API_URL: "https://api.ai.kept.hana.ondemand.com" }
};

/** The stand-in of one stored secret. */
function keptValue(key: string): unknown {
    if (key === "serviceAccount") return KEPT_SERVICE_ACCOUNT;
    return key === "serviceKey" ? KEPT_SERVICE_KEY : "kept-secret";
}

/** What a cloud key's edit form holds. */
export interface CloudKeyEdit {
    /** `fields` is the form; `signin` is a DigitalOcean sign-in, which has none;
     *  `loading` until the stored method is read. */
    kind: "loading" | "fields" | "signin";
    /** A key stored before the structured form: it needs a method and region. */
    raw: boolean;
    method: MethodKey;
    setMethod: (method: MethodKey) => void;
    values: Record<string, string>;
    set: (key: string, value: string) => void;
    kept: ReadonlySet<string>;
    invalid: Set<string>;
    /** Every field the method asks for is filled, or held, and valid. */
    ready: boolean;
    /** Something differs from what is stored. A raw key always does. */
    dirty: boolean;
    /** The request body: blank secrets are left for the server to keep. */
    credential: unknown;
    failureText: (reason: string) => string;
}

/** The methods a key's edit offers: a sign-in is only ever the one stored. */
export const EDIT_SKIP: readonly MethodKey[] = ["oauth"];

/** Reads a cloud key's stored method and non-secret fields (never a secret)
 *  and holds the edit. Null unless this is a cloud key and the screen can read it. */
export function useCloudKeyEdit(
    id: string,
    provider: string,
    read: ((input: unknown) => Promise<CloudEditRead>) | undefined
): CloudKeyEdit | null {
    const t = useTranslations("account");
    const enabled = isCloudProvider(provider) && read !== undefined;
    const cloud: CloudProvider = isCloudProvider(provider) ? provider : "amazon-bedrock";
    const [stored, setStored] = useState<CloudEditRead | null>(null);
    const [method, setMethod] = useState<MethodKey>(methodsOf(cloud)[0]!);
    const [values, set, setValues] = useCloudValues(DEFAULT_VALUES);

    useEffect(() => {
        if (!enabled || !read) return;
        let live = true;
        read({ id })
            .catch((): CloudEditRead => ({ state: "raw" }))
            .then((answer) => {
                if (!live) return;
                setStored(answer);
                if (answer.state === "cloud") {
                    setMethod(answer.view.method as MethodKey);
                    setValues({ ...DEFAULT_VALUES, ...answer.view.values });
                }
            });
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, enabled]);

    const view = stored?.state === "cloud" ? stored.view : null;
    const kept = useMemo(() => new Set(view && method === view.method ? view.kept : []), [view, method]);
    const credential = useMemo(() => payloadOf(cloud, method, values), [cloud, method, values]);
    const parsed = useMemo(() => {
        const stub: Record<string, unknown> | null = view
            ? {
                  provider: cloud,
                  method: view.method,
                  ...Object.fromEntries(
                      view.kept.map((key) => [key, keptValue(key)])
                  )
              }
            : null;
        return cloudCredentialSchema.safeParse(mergeCloudDraft(cloud, stub, credential as Record<string, unknown>));
    }, [cloud, view, credential]);

    if (!enabled) return null;
    const changed = (field: Field) =>
        field.kind === "text" || field.kind === "choice"
            ? (values[field.key] ?? "").trim() !== (view?.values[field.key] ?? DEFAULT_VALUES[field.key] ?? "").trim()
            : (values[field.key] ?? "").trim() !== "";
    const dirty = !view || method !== view.method || (METHODS[cloud][method] ?? []).some(changed);
    return {
        kind: stored === null ? "loading" : view?.method === "oauth" ? "signin" : "fields",
        raw: stored !== null && stored.state !== "cloud",
        method,
        setMethod,
        values,
        set,
        kept,
        invalid: invalidFields(parsed, values),
        ready: parsed.success,
        dirty,
        credential,
        failureText: (reason) => cloudFailureText(t, reason, CLOUDS.find((one) => one.provider === cloud)?.name ?? cloud)
    };
}

export type { CloudEditResult };
