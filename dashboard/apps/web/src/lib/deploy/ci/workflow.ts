/**
 * The file a repository needs to deploy from its own pipeline, ready to paste.
 * The command-line client comes from this same Polaris, so the two always match.
 */

import { ciAudience, type CiProvider } from "./rule";

export interface Workflow {
    /** Where it goes in the repository. */
    readonly file: string;
    readonly code: string;
}

/** A value as YAML takes it whatever is in it. */
const quoted = (value: string) => JSON.stringify(value);

const CLIENT = "/tmp/plr.mjs";
const fetchClient = `curl -fsSL "$POLARIS_URL/cli/polaris.mjs" -o ${CLIENT}`;

export function workflowFor(
    rule: { provider: CiProvider; branch: string; environment: string },
    on: { projectId: string; url: string; service: { ref: string; uploaded: boolean } }
): Workflow {
    const branch = quoted(rule.branch || "main");
    const verb = on.service.uploaded ? "up" : "deploy";
    const deploy = `node ${CLIENT} service ${verb} ${on.service.ref} --follow`;
    if (rule.provider === "gitlab") {
        return {
            file: ".gitlab-ci.yml",
            code: [
                "deploy:",
                "  image: node:22",
                "  rules:",
                `    - if: '$CI_COMMIT_BRANCH == ${branch.replaceAll("'", "''")}'`,
                ...(rule.environment ? [`  environment: ${quoted(rule.environment)}`] : []),
                "  id_tokens:",
                "    POLARIS_ID_TOKEN:",
                `      aud: ${quoted(ciAudience(on.projectId))}`,
                "  variables:",
                `    POLARIS_URL: ${quoted(on.url)}`,
                `    POLARIS_PROJECT: ${quoted(on.projectId)}`,
                "  script:",
                `    - ${fetchClient}`,
                `    - ${deploy}`,
                ""
            ].join("\n")
        };
    }
    return {
        file: ".github/workflows/deploy.yml",
        code: [
            "name: Deploy",
            "",
            "on:",
            "  push:",
            `    branches: [${branch}]`,
            "",
            "permissions:",
            "  contents: read",
            "  id-token: write",
            "",
            "jobs:",
            "  deploy:",
            "    runs-on: ubuntu-latest",
            ...(rule.environment ? [`    environment: ${quoted(rule.environment)}`] : []),
            "    env:",
            `      POLARIS_URL: ${quoted(on.url)}`,
            `      POLARIS_PROJECT: ${quoted(on.projectId)}`,
            "    steps:",
            "      - uses: actions/checkout@v7",
            `      - run: ${fetchClient}`,
            `      - run: ${deploy}`,
            ""
        ].join("\n")
    };
}
