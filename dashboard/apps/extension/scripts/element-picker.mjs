/**
 * `virtual:element-picker`: the element picker of Polaris's own previews
 * (`apps/web/src/lib/agents/preview-picker.ts`) as a function the extension can
 * inject into a tab. The script is a string there, and a manifest v3 page may
 * not evaluate one, so it becomes code at build time.
 */

import { PICKER_SCRIPT } from "../../web/src/lib/agents/preview-picker";

const ID = "virtual:element-picker";

export function elementPicker() {
    return {
        name: "polaris-element-picker",
        resolveId: (id) => (id === ID ? `\0${ID}` : null),
        load: (id) =>
            id === `\0${ID}`
                ? `export default function install() {\n    window.__polarisPickerTop = true;\n    ${PICKER_SCRIPT};\n}\n`
                : null
    };
}
