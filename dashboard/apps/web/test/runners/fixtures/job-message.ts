/** The job the golden message is built from. */

import type { TrustFacts } from "@/lib/runners/engine/trust";
import type { JobMessageInput } from "@/lib/runners/engine/job-message";

export const workflowText = `on: push
env:
  STAGE: ci
jobs:
  build:
    runs-on: self-hosted
    timeout-minutes: 30
    env: { NODE_ENV: test }
    outputs:
      version: \${{ steps.version.outputs.value }}
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - id: version
        name: Read the version
        run: echo "value=1.0.0" >> "$GITHUB_OUTPUT"
      - run: ./publish.sh
        shell: bash
        working-directory: packages/app
        if: github.ref == 'refs/heads/main'
        env: { KEY: "\${{ secrets.DEPLOY_KEY }}" }
        continue-on-error: true
        timeout-minutes: 5
      - name: Report \${{ matrix.node }} {done}
        if: \${{ failure() }}
        run: echo it's \${{ matrix.node }}
`;

export const trust: TrustFacts = {
    event: "push",
    ref: "refs/heads/main",
    repository: "example/repo",
    payload: { repository: { default_branch: "main" } }
};

export const input: JobMessageInput = {
    ids: {
        plan: "30000000-0000-4000-8000-000000000001",
        timeline: "10000000-0000-4000-8000-000000000001",
        job: "20000000-0000-4000-8000-000000000001"
    },
    accessToken: "fake-access-token-000000",
    token: "fake-job-token-000",
    secrets: { DEPLOY_KEY: "fake-key-line-one\nfake.key.two" },
    github: { repository: "example/repo", ref: "refs/heads/main", event_name: "push", event: { commits: [1] } },
    matrix: { node: 22 }
};
