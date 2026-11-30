/**
 * The egress proxy a restricted session's container goes out through.
 *
 * The session's container sits on a network with no route out
 * (`sealedNetwork`, created `--internal` by the host daemon), so nothing it
 * runs can open a connection anywhere by itself, whatever it does with its
 * own environment. Beside it, on that network and on the session's ordinary
 * one, runs this: a small HTTP proxy (CONNECT for TLS, absolute-URI requests
 * for plain HTTP) that lets through only the hosts of the policy
 * (`network.ts`). The session is pointed at it with the usual proxy
 * variables, which git, curl, npm, pip, Claude Code and Codex read; a program
 * that ignores them simply reaches nothing.
 *
 * Its own rules, beyond the list:
 *
 * - Only ports 443 and 80, except the hosts the policy trusts on one port
 *   (this Polaris, an endpoint the agent was configured with).
 * - A listed host is resolved here and connected to by the address resolved,
 *   never resolved twice, and never to a private, loopback or link-local
 *   address unless it is trusted - so a public name pointed at the LAN or a
 *   cloud's metadata address reaches neither.
 * - A refused request is answered 403 with a line saying which host, and the
 *   host (never a path, header or body) is printed to the proxy's own log.
 *
 * Node's standard library only, so it runs on the session image itself and
 * nothing new has to be pulled. Shipped as text and started with
 * `node`; `test/polar/environments/egress-proxy.test.ts` runs it for real.
 */

/** Where the proxy listens inside its container. */
export const EGRESS_PROXY_PORT = 3128;

export const EGRESS_PROXY_SCRIPT = String.raw`"use strict";
const http = require("http");
const net = require("net");
const dns = require("dns");

const policy = JSON.parse(Buffer.from(process.env.POLARIS_EGRESS_POLICY || "", "base64").toString("utf8") || "{}");
const exact = new Set(policy.exact || []);
const suffixes = policy.suffixes || [];
const trusted = new Set(policy.trusted || []);
const port = Number(process.env.POLARIS_EGRESS_PORT || 3128);
const IDLE_MS = 10 * 60 * 1000;

function allowed(host, target) {
  const name = String(host || "").toLowerCase().replace(/\.$/, "");
  if (!name) return null;
  if (trusted.has(name + ":" + target)) return "trusted";
  if (target !== 443 && target !== 80) return null;
  if (exact.has(name)) return "public";
  for (const suffix of suffixes) if (name.endsWith("." + suffix)) return "public";
  return null;
}

function v4Private(ip) {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !(n >= 0 && n <= 255))) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}

function isPrivate(address) {
  if (net.isIPv4(address)) return v4Private(address);
  const ip = address.toLowerCase();
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return v4Private(mapped[1]);
  return ip === "::" || ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd") ||
    ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb") ||
    ip.startsWith("ff") || ip.startsWith("64:ff9b:");
}

function resolve(host, kind, done) {
  if (net.isIP(host)) {
    if (kind !== "trusted" && isPrivate(host)) return done(new Error("private"));
    return done(null, host);
  }
  dns.lookup(host, { all: true }, (error, addresses) => {
    if (error || !addresses || addresses.length === 0) return done(new Error("unresolved"));
    const usable = kind === "trusted" ? addresses : addresses.filter((entry) => !isPrivate(entry.address));
    if (usable.length === 0) return done(new Error("private"));
    done(null, usable[0].address);
  });
}

function refuse(host, target) {
  process.stdout.write("polaris-egress: blocked " + String(host).slice(0, 253) + ":" + target + "\n");
}

function splitTarget(value, fallback) {
  const text = String(value || "");
  const v6 = text.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (v6) return [v6[1], v6[2] ? Number(v6[2]) : fallback];
  const at = text.lastIndexOf(":");
  if (at > 0 && /^\d+$/.test(text.slice(at + 1))) return [text.slice(0, at), Number(text.slice(at + 1))];
  return [text, fallback];
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url); } catch { res.writeHead(400).end(); return; }
  if (url.protocol !== "http:") { res.writeHead(400).end(); return; }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const target = url.port ? Number(url.port) : 80;
  const kind = allowed(host, target);
  if (!kind) {
    refuse(host, target);
    res.writeHead(403, { "content-type": "text/plain", "x-polaris-egress": "blocked" });
    res.end("polaris: this environment does not allow " + host + "\n");
    return;
  }
  resolve(host, kind, (error, address) => {
    if (error) { res.writeHead(502, { "content-type": "text/plain" }).end("polaris: " + host + " could not be reached\n"); return; }
    const headers = Object.assign({}, req.headers);
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = http.request({ host: address, port: target, method: req.method, path: url.pathname + url.search, headers, setHost: false });
    upstream.on("response", (answer) => { res.writeHead(answer.statusCode || 502, answer.headers); answer.pipe(res); });
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); });
    upstream.setTimeout(IDLE_MS, () => upstream.destroy());
    req.pipe(upstream);
  });
});

server.on("connect", (req, client, head) => {
  const [host, target] = splitTarget(req.url, 443);
  client.on("error", () => client.destroy());
  const kind = allowed(host, target);
  if (!kind) {
    refuse(host, target);
    client.end("HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nx-polaris-egress: blocked\r\nconnection: close\r\n\r\npolaris: this environment does not allow " + host + "\n");
    return;
  }
  resolve(host, kind, (error, address) => {
    if (error) { client.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n"); return; }
    const upstream = net.connect({ host: address, port: target });
    upstream.setTimeout(IDLE_MS, () => { upstream.destroy(); client.destroy(); });
    client.setTimeout(IDLE_MS, () => { upstream.destroy(); client.destroy(); });
    upstream.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => { if (!client.destroyed) client.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n"); });
    client.on("close", () => upstream.destroy());
  });
});

server.maxConnections = 1024;
server.on("clientError", (error, socket) => socket.destroy());
server.listen(port, process.env.POLARIS_EGRESS_BIND || "0.0.0.0", () => {
  process.stdout.write("polaris-egress: listening on " + port + "\n");
});
`;

/** The proxy and its policy as the variables its container starts from. */
export function egressProxyEnv(policy: unknown): Record<string, string> {
    return {
        POLARIS_EGRESS_PROXY: Buffer.from(EGRESS_PROXY_SCRIPT, "utf8").toString("base64"),
        POLARIS_EGRESS_POLICY: Buffer.from(JSON.stringify(policy), "utf8").toString("base64"),
        POLARIS_EGRESS_PORT: String(EGRESS_PROXY_PORT)
    };
}

/** What the proxy's container runs: the script written out of its variable,
 *  then node on it. Encoded, since a command argument may carry no line break. */
export const EGRESS_PROXY_COMMAND: readonly string[] = [
    "sh",
    "-c",
    'printf %s "$POLARIS_EGRESS_PROXY" | base64 -d > /tmp/polaris-egress.js && exec node /tmp/polaris-egress.js'
];

/** The variables that point a session's programs at its proxy. Both spellings,
 *  since curl reads the lowercase one and most else the upper. Node 24's own
 *  fetch reads them too once told to. */
export function proxyVariables(proxyHost: string): Record<string, string> {
    const url = `http://${proxyHost}:${EGRESS_PROXY_PORT}`;
    const local = "localhost,127.0.0.1,::1";
    return {
        HTTP_PROXY: url,
        HTTPS_PROXY: url,
        http_proxy: url,
        https_proxy: url,
        NO_PROXY: local,
        no_proxy: local,
        NODE_USE_ENV_PROXY: "1"
    };
}
