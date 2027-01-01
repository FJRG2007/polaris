/** A new pull request's description: the repository's template on top, and the
 *  session's own words under it. Pure, so the dialog can use it. */

const BODY_MAX = 60_000;

export function withTemplate(template: string, body: string): string {
    return [template.trim(), body].filter(Boolean).join("\n\n").slice(0, BODY_MAX);
}
