/**
 * The sidebar's page. Nothing runs but this extension's own script, carrying a
 * nonce made for this page; nothing is loaded from elsewhere and nothing can be
 * fetched from inside it. Every text reaches it as data and is set as text.
 */

import { randomBytes } from "node:crypto";

const escape = (value: string): string =>
    value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function viewHtml(options: {
    readonly cspSource: string;
    readonly script: string;
    readonly style: string;
    readonly language: string;
    readonly strings: Record<string, string>;
    readonly nonce?: string;
}): string {
    const nonce = options.nonce ?? randomBytes(16).toString("base64");
    const csp = [
        "default-src 'none'",
        `style-src ${options.cspSource}`,
        `font-src ${options.cspSource}`,
        `img-src ${options.cspSource}`,
        `script-src 'nonce-${nonce}'`,
        "base-uri 'none'",
        "form-action 'none'"
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="${escape(options.language)}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escape(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${escape(options.style)}">
<title>Polaris</title>
</head>
<body data-strings="${escape(JSON.stringify(options.strings))}">
<script nonce="${nonce}" src="${escape(options.script)}"></script>
</body>
</html>`;
}
