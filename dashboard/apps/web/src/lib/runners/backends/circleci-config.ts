/**
 * The one file CircleCI reads from Polaris's repository, `runner/circleci.yml`:
 * boot a machine, decrypt what Polaris sent, run it. Nothing else belongs in it.
 *
 * No imports: the CI guard loads this module with plain Node
 * (.github/scripts/circleci-runner.mjs).
 */

export const CIRCLECI_CHUNKS = 40;

export function renderCircleciConfig(decrypt: string): string {
    const names = Array.from({ length: CIRCLECI_CHUNKS }, (_, index) => `p${index}`);
    const parameters = names.map((name) => `  ${name}:\n    type: string\n    default: ""`).join("\n");
    const joined = names.map((name) => `<< pipeline.parameters.${name} >>`).join("");
    return `# Read by the CircleCI project Polaris sets up. It boots one GitHub Actions
# runner for one job. Generated: see lib/runners/backends/circleci-config.ts.
version: 2.1
parameters:
  size:
    type: string
    default: medium
${parameters}
jobs:
  runner:
    machine:
      image: ubuntu-2404:current
    resource_class: << pipeline.parameters.size >>
    steps:
      - run:
          name: Polaris runner
          no_output_timeout: 5h
          command: |
            printf '%s' "${joined}" | ${decrypt}
workflows:
  polaris:
    when: << pipeline.parameters.p0 >>
    jobs:
      - runner
`;
}
