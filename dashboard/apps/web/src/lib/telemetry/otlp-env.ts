/**
 * What tells a deployed service's OpenTelemetry where to send its traces and metrics. Every
 * OpenTelemetry SDK reads these names by itself; a service without one ignores them.
 */

const OURS = [
    "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
    "OTEL_EXPORTER_OTLP_TRACES_PROTOCOL",
    "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
    "OTEL_EXPORTER_OTLP_METRICS_PROTOCOL",
    "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE",
    "OTEL_RESOURCE_ATTRIBUTES"
] as const;

export function otlpEnv(endpoint: string, environment: string): Record<string, string> {
    if (!endpoint) return {};
    return {
        // An address per signal, so a service's own choice for its logs is untouched.
        // These are used as they are, with nothing added to them.
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${endpoint}/v1/traces`,
        OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: "http/protobuf",
        OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: `${endpoint}/v1/metrics`,
        OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: "http/protobuf",
        // What was added since the last report rather than a total, so copies of one
        // service add up and a restart is not a drop.
        OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE: "delta",
        OTEL_RESOURCE_ATTRIBUTES: `deployment.environment.name=${encodeURIComponent(environment)}`
    };
}

/**
 * The environment without Polaris's address when the service has an exporter of its own.
 * An address set for every signal is outranked by one for traces alone, so ours would win
 * over the one somebody chose.
 */
export function withoutOurOtlp(env: Record<string, string>): Record<string, string> {
    const own = Object.keys(env).some((key) => /^OTEL_(EXPORTER_|TRACES_EXPORTER$|SDK_DISABLED$)/.test(key) && !(OURS as readonly string[]).includes(key));
    if (!own) return env;
    const kept = { ...env };
    for (const signal of ["TRACES", "METRICS"]) {
        const name = `OTEL_EXPORTER_OTLP_${signal}`;
        if (!/\/api\/telemetry\/api\/\d+\/otlp\//.test(kept[`${name}_ENDPOINT`] ?? "")) continue;
        delete kept[`${name}_ENDPOINT`];
        delete kept[`${name}_PROTOCOL`];
        delete kept[`${name}_TEMPORALITY_PREFERENCE`];
    }
    return kept;
}
