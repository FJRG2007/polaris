/**
 * What GitHub's machines have and the runner image does not: without `zstd` a job
 * never finds a cache one of those machines saved, and without a compiler a
 * package with a native part does not build. Node is the one the runner brings, for a
 * step that runs a script before setting up its own. Put in while the runner is starting,
 * so no job waits for it, and a mirror that does not answer never costs the runner.
 *
 * Kept on the server: it names a path on the machine, and everything `@polaris/core`
 * exports can reach the browser, where the build refuses such a path.
 */
export const RUNNER_TOOLS = [
    "command -v node >/dev/null || sudo -n ln -sf \"$(ls -d /home/runner/externals/node*/bin/node | grep -v alpine | sort -V | tail -n 1)\" /usr/local/bin/node || true",
    "sudo -n timeout 120 sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends zstd xz-utils make g++' >/dev/null 2>&1 || true"
].join("; ");
