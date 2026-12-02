/**
 * The variables editor over variables a form already holds: listed from the
 * entries it is handed, every value known (so shown and copied without a
 * request), none of them secret, and saved by the form itself through the
 * editor's `onChange`.
 */

import type { EnvVarView } from "@/lib/env-var-service";
import type { VariableSource } from "./variables-editor";

export function localVariableSource(entries: readonly { key: string; value: string }[]): VariableSource {
    const rows: EnvVarView[] = entries.map(({ key, value }) => ({
        id: `variable:${key}`,
        key,
        value,
        isSecret: false,
        sealed: false,
        needsValue: false,
        generator: null
    }));
    return { secrets: false, list: async () => rows };
}
