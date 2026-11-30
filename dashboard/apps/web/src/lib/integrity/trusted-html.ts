/**
 * Polaris' one Trusted Types policy (`polaris`, docs/integrity.md): markup
 * Polaris writes into the page goes through here, so that once
 * `require-trusted-types-for 'script'` is enforced (lib/integrity/csp) every
 * other way of writing markup is refused and named in a report.
 *
 * It changes nothing it is given. What makes that safe is who may call it:
 * only code whose markup is already sanitized or escaped - DOMPurify on Drive
 * documents, Markdown and mail search marks, highlighter output (which escapes
 * the text it colors), KaTeX and the sanitized Mermaid SVG. Each caller is
 * listed in docs/integrity.md; a new one is a security review, not a refactor.
 *
 * Typed as `string`, which is what React's `__html` and `innerHTML` accept;
 * in a browser with Trusted Types it is a `TrustedHTML`, which both pass on
 * untouched. On the server, and in a browser without Trusted Types, it is the
 * string itself.
 */

interface PolicyFactory {
    createPolicy(name: string, rules: { createHTML(input: string): string }): { createHTML(input: string): unknown };
}

let policy: { createHTML(input: string): unknown } | null | undefined;

export function trustedHtml(html: string): string {
    if (policy === undefined) {
        const factory = (globalThis as { trustedTypes?: PolicyFactory }).trustedTypes;
        try {
            policy = factory ? factory.createPolicy("polaris", { createHTML: (input) => input }) : null;
        } catch {
            // Refused (a policy name the page's policy does not list): leave the
            // markup a string, which a report-only policy reports and allows.
            policy = null;
        }
    }
    return (policy ? policy.createHTML(html) : html) as string;
}
