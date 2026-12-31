/**
 * The script a forge run's container executes: fetch the commit, then run the
 * repository's GitHub Actions workflows with nektos/act, using the container
 * itself as the runner (`-self-hosted`), so no container engine is handed to the
 * job.
 *
 * The clone credential arrives in the environment and is gone before any code
 * from the repository runs: the script replaces itself without it, which also
 * takes it out of `/proc/1/environ`.
 */

import { quoteArg } from "@polaris/deploy";

/** The pinned release, with the checksums its `checksums.txt` publishes. */
export const ACT_VERSION = "0.2.99";
const ACT_SHA256 = {
    x86_64: "244abf6b011257ae959be907d618a8243863991020190c9107e151b545e32cdd",
    arm64: "e7544abd0d74a06fd63a158a45c0f935c54a3f8759bf4c615034b1eb66d3a950"
} as const;

export const CLONE_AUTH_ENV = "POLARIS_CLONE_AUTH";

/** The labels every workflow can name, whatever it also names. */
const DEFAULT_LABELS = ["ubuntu-latest", "ubuntu-24.04", "ubuntu-22.04", "self-hosted"];

export interface JobScriptInput {
    readonly cloneUrl: string;
    readonly fetchRef: string;
    readonly sha: string;
    /** The GitHub Actions event name the workflows are matched against. */
    readonly event: string;
    readonly eventPayload: unknown;
    readonly defaultBranch: string;
    /** One file under `.github/workflows`, or null for all that match. */
    readonly workflow: string | null;
    readonly labels: readonly string[];
    /** Names only; the values are in the environment. */
    readonly secretNames: readonly string[];
    /** Printed with the result, so a step cannot forge the outcome. */
    readonly marker: string;
}

export function jobScript(input: JobScriptInput): string {
    const platforms = [...new Set([...DEFAULT_LABELS, ...input.labels])]
        .map((label) => `-P ${quoteArg(`${label}=-self-hosted`)}`)
        .join(" ");
    const secrets = input.secretNames.map((name) => `-s ${quoteArg(name)}`).join(" ");
    const workflow = input.workflow
        ? `-W ${quoteArg(`.github/workflows/${input.workflow}`)}`
        : "";
    const event = Buffer.from(JSON.stringify(input.eventPayload), "utf8").toString("base64");

    return `set -u
WORK="$HOME/polaris-job"

finish() {
    echo "polaris-run-result=$1 ${input.marker}"
    exit 0
}

if [ "\${1:-}" != run ]; then
    mkdir -p "$WORK/src"
    cd "$WORK/src" || exit 1
    if [ -n "\${${CLONE_AUTH_ENV}:-}" ]; then
        export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraHeader
        export GIT_CONFIG_VALUE_0="Authorization: Basic $${CLONE_AUTH_ENV}"
    fi
    export GIT_TERMINAL_PROMPT=0
    git init -q . && git remote add origin ${quoteArg(input.cloneUrl)} || finish failed
    git fetch -q --depth=50 origin ${quoteArg(input.fetchRef)} || finish failed
    git checkout -q --detach ${quoteArg(input.sha)} || finish failed
    exec env -u ${CLONE_AUTH_ENV} -u GIT_CONFIG_COUNT -u GIT_CONFIG_KEY_0 -u GIT_CONFIG_VALUE_0 sh "$0" run
fi

# Wrapped in a function so the whole of it is read before the file, which holds
# the result marker, is removed.
main() {
    rm -f "$0"
    cd "$WORK/src" || finish failed
    case "$(uname -m)" in
        x86_64) ARCH=x86_64 SHA=${ACT_SHA256.x86_64} ;;
        aarch64 | arm64) ARCH=arm64 SHA=${ACT_SHA256.arm64} ;;
        *) echo "Polaris cannot run workflows on this processor"; finish failed ;;
    esac
    curl -fsSL --retry 3 -o "$WORK/act.tar.gz" "https://github.com/nektos/act/releases/download/v${ACT_VERSION}/act_Linux_$ARCH.tar.gz" || finish failed
    echo "$SHA  $WORK/act.tar.gz" | sha256sum -c - >/dev/null || finish failed
    tar xzf "$WORK/act.tar.gz" -C "$WORK" act || finish failed
    for dir in "$HOME"/externals/node*/bin; do
        [ -d "$dir" ] && PATH="$dir:$PATH"
    done
    export PATH
    printf '%s' ${quoteArg(event)} | base64 -d > "$WORK/event.json"
    "$WORK/act" ${quoteArg(input.event)} ${platforms} ${workflow} ${secrets} \\
            --eventpath "$WORK/event.json" --defaultbranch ${quoteArg(input.defaultBranch)} \\
            --artifact-server-path "$WORK/artifacts" > "$WORK/log" 2>&1
    CODE=$?
    # Only the end is kept, small enough that the result line is always read back.
    tail -c 6000 "$WORK/log"
    echo
    if grep -qE "Could not find any stages|Skipping unsupported platform" "$WORK/log"; then
        echo "No job ran: no workflow matches this event, or its runs-on is not available."
        finish failed
    fi
    [ "$CODE" = 0 ] && finish success
    finish failed
}
main
`;
}

/** The outcome a finished run printed, or failed when it never got that far. */
export function runResult(log: string, marker: string): "success" | "failed" {
    return log.includes(`polaris-run-result=success ${marker}`) ? "success" : "failed";
}
