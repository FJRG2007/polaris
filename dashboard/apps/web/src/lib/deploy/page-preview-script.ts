/**
 * Takes one picture of a page inside the preview's own container: what the page looks
 * like a few seconds after it loaded, or after fifteen when it never finishes.
 *
 * The browser is spoken to over its own pipe. Its `--screenshot` and `--dump-dom`
 * switches never come back in current builds, not even for an empty page.
 *
 * Run as `bash -c SCRIPT polaris <file to write> <browser and its switches...> <address>`.
 */
export const SHOOT_SCRIPT = `out=$1; shift; url=\${!#}; set -- "\${@:1:$#-1}"
rm -f /tmp/say /tmp/hear; mkfifo /tmp/say /tmp/hear || exit 10
"$@" --remote-debugging-pipe about:blank 3</tmp/say 4>/tmp/hear 2>/dev/null &
browser=$!
exec 5>/tmp/say 6</tmp/hear
trap 'kill $browser 2>/dev/null; rm -f /tmp/say /tmp/hear' EXIT
tell() { printf '%s\\0' "$1" >&5; }
# The next message that holds $1, or a failure once $2 seconds are up.
hear() { local end=$((SECONDS + $2)); while [ $SECONDS -lt $end ]; do IFS= read -r -d '' -t $((end - SECONDS + 1)) -u 6 said || return 1; case $said in *"$1"*) return 0 ;; esac; done; return 1; }
tell '{"id":1,"method":"Target.setAutoAttach","params":{"autoAttach":true,"waitForDebuggerOnStart":false,"flatten":true}}'
hear '"type":"page"' 15 || exit 11
session=\${said#*\\"sessionId\\":\\"}; session=\${session%%\\"*}
on() { tell "{\\"id\\":$1,\\"sessionId\\":\\"$session\\",\\"method\\":\\"$2\\",\\"params\\":$3}"; }
on 2 Page.enable '{}'; hear '"id":2,' 5 || exit 12
on 3 Page.navigate "{\\"url\\":\\"$url\\"}"
hear '"id":3,' 20 || exit 13
case $said in *'"errorText"'*) exit 14 ;; esac
# Loaded or not by then, what is on the screen is what a visitor has in front.
hear Page.loadEventFired 15; sleep 3
on 4 Page.captureScreenshot '{"format":"jpeg","quality":92}'
hear '"id":4,' 20 || exit 15
data=\${said#*\\"data\\":\\"}; printf '%s' "\${data%%\\"*}" | base64 -d > "$out"; [ -s "$out" ]`;
