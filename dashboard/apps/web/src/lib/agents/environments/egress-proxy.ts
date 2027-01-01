/**
 * The egress proxy beside a session whose environment restricts its network,
 * or holds network secrets.
 *
 * A restricted session's container sits on a network with no route out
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
 * Network secrets, the way Claude Code on the web keeps them: a value bound
 * to a host and a header that the proxy adds to the requests going to that
 * host, so the value never enters the agent's container - not its
 * environment, not a file, not a process. For that the proxy has to read the
 * request, which over HTTPS means ending the TLS connection here, for those
 * hosts only:
 *
 * - A certificate authority of the proxy's own, made the first time it starts
 *   and kept in its own container. Its key never leaves the proxy; its
 *   certificate is published at `EGRESS_CA_PATH` for the session's boot to
 *   trust, and is name-constrained to exactly the hosts that hold secrets and
 *   to no IP address, so even that certificate could vouch for nothing else.
 * - A CONNECT to one of those hosts is answered by the proxy itself with a
 *   certificate it signs for that host, each request read, the client's own
 *   value of the bound header dropped and the secret's put in its place, and
 *   sent on over a NEW TLS connection to the real host, verified against the
 *   public certificate authorities the way any client verifies it. A host
 *   that does not present a valid certificate for its own name gets nothing.
 * - Every other host is tunneled as before: the proxy never sees inside.
 * - Plain HTTP never carries a secret.
 *
 * An environment with full network access and network secrets gets the same
 * proxy with an open policy: everything is tunneled as the container would
 * reach it by itself, and only the bound hosts are read.
 *
 * Node's standard library only, so it runs on the session image itself and
 * nothing new has to be pulled - which is also why the certificates are
 * written here in DER by hand: Node can sign, but has no certificate builder.
 * Shipped as text and started with `node`;
 * `test/polar/environments/egress-proxy.test.ts` and `network-secrets.test.ts`
 * run it for real.
 */

/** Where the proxy listens inside its container. */
export const EGRESS_PROXY_PORT = 3128;

/** Where the proxy answers with its certificate authority, for the boot. */
export const EGRESS_CA_PATH = "/polaris-egress/ca.pem";

/** One header the proxy adds to every request to `host`. `value` is the
 *  whole header value (prefix and all). Only ever in the proxy's own environment. */
export interface InjectedHeader {
    readonly host: string;
    readonly header: string;
    readonly value: string;
}

export const EGRESS_PROXY_SCRIPT = String.raw`"use strict";
const http = require("http");
const https = require("https");
const net = require("net");
const tls = require("tls");
const dns = require("dns");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const CA_PATH = "/polaris-egress/ca.pem";
const IDLE_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// Certificates, in DER, by hand
// ---------------------------------------------------------------------------

function derLength(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) { bytes.unshift(n & 0xff); n = Math.floor(n / 256); }
  return Buffer.from([0x80 | bytes.length].concat(bytes));
}
function der(tag, parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}
function seq() { return der(0x30, Array.from(arguments)); }
function oid(text) {
  const parts = text.split(".").map(Number);
  const bytes = [40 * parts[0] + parts[1]];
  for (const value of parts.slice(2)) {
    const chunk = [value & 0x7f];
    let rest = Math.floor(value / 128);
    while (rest > 0) { chunk.unshift(0x80 | (rest & 0x7f)); rest = Math.floor(rest / 128); }
    for (const b of chunk) bytes.push(b);
  }
  return der(0x06, [Buffer.from(bytes)]);
}
function integer(bytes) {
  let b = Buffer.from(bytes);
  while (b.length > 1 && b[0] === 0 && b[1] < 0x80) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return der(0x02, [b]);
}
function bool(value) { return der(0x01, [Buffer.from([value ? 0xff : 0])]); }
function octets(bytes) { return der(0x04, [bytes]); }
function bitString(bytes, unused) { return der(0x03, [Buffer.from([unused || 0]), bytes]); }
function utf8(text) { return der(0x0c, [Buffer.from(text, "utf8")]); }
function time(date) {
  const pad = (n) => String(n).padStart(2, "0");
  const year = date.getUTCFullYear();
  const rest = pad(date.getUTCMonth() + 1) + pad(date.getUTCDate()) + pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) + pad(date.getUTCSeconds()) + "Z";
  return year >= 2050 ? der(0x18, [Buffer.from(String(year) + rest)]) : der(0x17, [Buffer.from(String(year).slice(2) + rest)]);
}
function distinguished(commonName) {
  return seq(
    der(0x31, [seq(oid("2.5.4.10"), utf8("Polaris"))]),
    der(0x31, [seq(oid("2.5.4.3"), utf8(commonName))])
  );
}
function extension(id, critical, value) {
  return critical ? seq(oid(id), bool(true), octets(value)) : seq(oid(id), octets(value));
}
const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));
function keyId(publicKey) {
  return crypto.createHash("sha1").update(publicKey.export({ type: "spki", format: "der" })).digest();
}
function dnsName(host) { return der(0x82, [Buffer.from(host, "ascii")]); }
function ipName(address) { return der(0x87, [Buffer.from(address.split(".").map(Number))]); }
function pem(derBytes) {
  const body = derBytes.toString("base64").match(/.{1,64}/g).join("\n");
  return "-----BEGIN CERTIFICATE-----\n" + body + "\n-----END CERTIFICATE-----\n";
}
function serial() {
  const bytes = crypto.randomBytes(16);
  bytes[0] = (bytes[0] & 0x7f) | 0x01;
  return integer(bytes);
}

/**
 * A certificate: subject and issuer, both keys, and what it may do. EC P-256
 * and SHA-256, with the extensions the strict verifiers ask for (Python 3.13
 * and OpenSSL's strict mode want both key identifiers and critical usages).
 */
function certificate(spec) {
  const now = Date.now();
  const extensions = [
    extension("2.5.29.19", true, spec.ca ? seq(bool(true), integer([0])) : seq()),
    // keyCertSign and cRLSign for the authority; digitalSignature for a host.
    extension("2.5.29.15", true, spec.ca ? bitString(Buffer.from([0x06]), 1) : bitString(Buffer.from([0x80]), 7)),
    extension("2.5.29.14", false, octets(keyId(spec.publicKey))),
    extension("2.5.29.35", false, seq(der(0x80, [keyId(spec.issuerPublicKey)])))
  ];
  if (spec.ca && spec.permitted && spec.permitted.length > 0) {
    // Only ever the hosts that hold secrets: what this authority can vouch for.
    // Name constraints bind each name type on its own, so every address is
    // excluded too (0.0.0.0/0 and ::/0): it can vouch for no IP at all.
    const everyAddress = [der(0x87, [Buffer.alloc(8)]), der(0x87, [Buffer.alloc(32)])].map((name) => seq(name));
    extensions.push(extension("2.5.29.30", true, seq(der(0xa0, spec.permitted.map((host) => seq(dnsName(host)))), der(0xa1, everyAddress))));
  }
  if (!spec.ca) {
    extensions.push(extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))));
    extensions.push(extension("2.5.29.17", false, seq.apply(null, spec.names.map((name) => net.isIPv4(name) ? ipName(name) : dnsName(name)))));
  }
  const tbs = seq(
    der(0xa0, [integer([2])]),
    serial(),
    ECDSA_SHA256,
    distinguished(spec.issuer),
    seq(time(new Date(now - 60 * 60 * 1000)), time(new Date(now + spec.days * 24 * 60 * 60 * 1000))),
    distinguished(spec.subject),
    spec.publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, [seq.apply(null, extensions)])
  );
  const signature = crypto.sign("sha256", tbs, spec.issuerKey);
  return pem(seq(tbs, ECDSA_SHA256, bitString(signature, 0)));
}

function keyPair() {
  return crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
}

/** A certificate authority for these hosts, valid for a year. */
function mintCa(hosts) {
  const keys = keyPair();
  const cert = certificate({
    ca: true,
    subject: "Polaris session egress",
    issuer: "Polaris session egress",
    publicKey: keys.publicKey,
    issuerPublicKey: keys.publicKey,
    issuerKey: keys.privateKey,
    permitted: hosts,
    days: 365
  });
  return { key: keys.privateKey, cert: cert };
}

/** A certificate for one host, signed by the authority, valid for thirty days. */
function mintLeaf(ca, leafKeys, host) {
  return certificate({
    ca: false,
    subject: host,
    issuer: "Polaris session egress",
    publicKey: leafKeys.publicKey,
    issuerPublicKey: crypto.createPublicKey(ca.key),
    issuerKey: ca.key,
    names: [host],
    days: 30
  });
}

/**
 * The authority kept in the proxy's own container, so a restart of the
 * proxy keeps the one the session already trusts. Made again when it is
 * missing, unreadable, close to expiring, or for a different set of hosts.
 */
function loadOrMintCa(dir, hosts) {
  const keyFile = path.join(dir, "ca.key");
  const certFile = path.join(dir, "ca.pem");
  const hostsFile = path.join(dir, "hosts.json");
  try {
    const key = crypto.createPrivateKey(fs.readFileSync(keyFile));
    const cert = fs.readFileSync(certFile, "utf8");
    const kept = JSON.parse(fs.readFileSync(hostsFile, "utf8"));
    const parsed = new crypto.X509Certificate(cert);
    const fresh = Date.parse(parsed.validTo) - Date.now() > 7 * 24 * 60 * 60 * 1000;
    if (fresh && parsed.checkPrivateKey(key) && JSON.stringify(kept) === JSON.stringify(hosts)) return { key: key, cert: cert };
  } catch (error) {
    // Nothing kept yet, or nothing usable: made again below.
  }
  const made = mintCa(hosts);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, made.key.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  fs.writeFileSync(certFile, made.cert, { mode: 0o644 });
  fs.writeFileSync(hostsFile, JSON.stringify(hosts), { mode: 0o600 });
  return made;
}

// ---------------------------------------------------------------------------
// The policy
// ---------------------------------------------------------------------------

function decode(name) {
  const raw = process.env[name] || "";
  return raw ? JSON.parse(Buffer.from(raw, "base64").toString("utf8")) : null;
}

function v4Private(ip) {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !(n >= 0 && n <= 255))) return true;
  const a = p[0], b = p[1];
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}

// The server name a TLS ClientHello asks for, read from the first record a
// tunnel's client sends: { done: false } while the record is still arriving,
// { done: true, tls: false } when it is not TLS, and the name (or null when
// the hello names none). Bounded: one record, at most 16 KiB.
const HELLO_MOST = 16384 + 5;
function helloName(buf) {
  if (buf.length < 1) return { done: false };
  if (buf[0] !== 0x16) return { done: true, tls: false };
  if (buf.length < 5) return { done: false };
  const recordLength = buf.readUInt16BE(3);
  if (recordLength > 16384) return { done: true, tls: false };
  if (buf.length < 5 + recordLength) return { done: false };
  const end = 5 + recordLength;
  let at = 5;
  if (buf[at] !== 0x01) return { done: true, tls: false };
  at += 4; // handshake type and length
  at += 2 + 32; // client version and random
  if (at + 1 > end) return { done: true, tls: true, name: null };
  at += 1 + buf[at]; // session id
  if (at + 2 > end) return { done: true, tls: true, name: null };
  at += 2 + buf.readUInt16BE(at); // cipher suites
  if (at + 1 > end) return { done: true, tls: true, name: null };
  at += 1 + buf[at]; // compression methods
  if (at + 2 > end) return { done: true, tls: true, name: null };
  const extensionsEnd = Math.min(end, at + 2 + buf.readUInt16BE(at));
  at += 2;
  while (at + 4 <= extensionsEnd) {
    const type = buf.readUInt16BE(at);
    const length = buf.readUInt16BE(at + 2);
    const body = at + 4;
    if (body + length > extensionsEnd) break;
    if (type === 0) {
      // server_name: a list of (type, length, name); the host name is type 0.
      let item = body + 2;
      const listEnd = Math.min(body + length, item + buf.readUInt16BE(body));
      while (item + 3 <= listEnd) {
        const nameType = buf[item];
        const nameLength = buf.readUInt16BE(item + 1);
        if (item + 3 + nameLength > listEnd) break;
        if (nameType === 0) return { done: true, tls: true, name: buf.toString("latin1", item + 3, item + 3 + nameLength).toLowerCase().replace(/\.$/, "") };
        item += 3 + nameLength;
      }
      return { done: true, tls: true, name: null };
    }
    at = body + length;
  }
  return { done: true, tls: true, name: null };
}

function isPrivate(address) {
  if (net.isIPv4(address)) return v4Private(address);
  const ip = address.toLowerCase();
  // IPv4 inside IPv6 - mapped (::ffff:) or the old compatible form (::a.b.c.d),
  // dotted or in hex - is judged as the IPv4 address it carries.
  const mapped = ip.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return v4Private(mapped[1]);
  const hex = ip.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
    return v4Private([hi >> 8, hi & 255, lo >> 8, lo & 255].join("."));
  }
  return ip === "::" || ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd") ||
    ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb") ||
    ip.startsWith("ff") || ip.startsWith("64:ff9b:");
}

function splitTarget(value, fallback) {
  const text = String(value || "");
  const v6 = text.match(/^\[([^\]]+)\](?::(\d+))?$/);
  if (v6) return [v6[1], v6[2] ? Number(v6[2]) : fallback];
  const at = text.lastIndexOf(":");
  if (at > 0 && /^\d+$/.test(text.slice(at + 1))) return [text.slice(0, at), Number(text.slice(at + 1))];
  return [text, fallback];
}

/** Headers that belong to one connection, never forwarded as they came. */
const HOP = ["connection", "keep-alive", "proxy-connection", "proxy-authorization", "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade"];

function forwardable(headers, keepUpgrade) {
  const out = Object.assign({}, headers);
  const named = String(headers.connection || "").split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  for (const name of HOP.concat(named)) {
    if (keepUpgrade && (name === "connection" || name === "upgrade")) continue;
    delete out[name];
  }
  return out;
}

function main() {
  const policy = decode("POLARIS_EGRESS_POLICY") || {};
  const open = policy.open === true;
  const exact = new Set(policy.exact || []);
  const suffixes = policy.suffixes || [];
  const trusted = new Set(policy.trusted || []);
  // The services on the proxy's own networks, by the names they have there:
  // an environment of deployed services, whose programs send every request
  // through here, the ones to a service beside them included.
  const beside = policy.beside === true;
  const port = Number(process.env.POLARIS_EGRESS_PORT || 3128);

  // The secrets, by host. Read once and taken out of this process's own
  // environment, which nothing here needs again.
  const bound = new Map();
  for (const entry of decode("POLARIS_EGRESS_SECRETS") || []) {
    const host = String(entry.host || "").toLowerCase();
    const header = String(entry.header || "").toLowerCase();
    if (!host || !header || typeof entry.value !== "string") continue;
    if (!bound.has(host)) bound.set(host, []);
    bound.get(host).push({ header: header, value: entry.value });
  }
  delete process.env.POLARIS_EGRESS_SECRETS;
  const interceptHosts = Array.from(bound.keys()).sort();

  let ca = null;
  let leafKeys = null;
  const leaves = new Map();
  if (interceptHosts.length > 0) {
    ca = loadOrMintCa(process.env.POLARIS_EGRESS_STATE || "/tmp/polaris-egress-ca", interceptHosts);
    leafKeys = keyPair();
  }

  /** The TLS context the proxy answers a bound host with, minted once a month. */
  function contextFor(host) {
    const kept = leaves.get(host);
    if (kept && kept.until > Date.now()) return kept.context;
    const cert = mintLeaf(ca, leafKeys, host);
    const context = tls.createSecureContext({
      key: leafKeys.privateKey.export({ type: "pkcs8", format: "pem" }),
      cert: cert,
      minVersion: "TLSv1.2"
    });
    leaves.set(host, { context: context, until: Date.now() + 20 * 24 * 60 * 60 * 1000 });
    return context;
  }

  function allowed(host, target) {
    const name = String(host || "").toLowerCase().replace(/\.$/, "");
    if (!name) return null;
    if (open) return "trusted";
    if (trusted.has(name + ":" + target)) return "trusted";
    if (beside && name !== "localhost" && (/^[a-z][a-z0-9_-]*$/.test(name) || name.endsWith(".polaris.internal"))) return "beside";
    if (target !== 443 && target !== 80) return null;
    if (exact.has(name)) return "public";
    for (const suffix of suffixes) if (name.endsWith("." + suffix)) return "public";
    return null;
  }

  // Whether an address is on one of the networks this proxy is on.
  function isBeside(address) {
    const list = new net.BlockList();
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries || []) {
        if (entry.internal || !entry.cidr) continue;
        list.addSubnet(entry.address.split("%")[0], Number(entry.cidr.split("/")[1]), entry.family === "IPv6" ? "ipv6" : "ipv4");
      }
    }
    return list.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");
  }

  // Every usable address of a host, resolved once: a connection tries them in
  // turn (Node's happy eyeballs) rather than failing on a first one that does
  // not answer - an IPv6 address with no route, say - and never asks DNS again.
  function resolve(host, kind, done) {
    if (net.isIP(host)) {
      if (kind !== "trusted" && isPrivate(host)) return done(new Error("private"));
      return done(null, [{ address: host, family: net.isIP(host) }]);
    }
    dns.lookup(host, { all: true }, (error, addresses) => {
      if (error || !addresses || addresses.length === 0) return done(new Error("unresolved"));
      const usable = kind === "trusted" ? addresses
        : addresses.filter((entry) => kind === "beside" ? isBeside(entry.address) : !isPrivate(entry.address));
      if (usable.length === 0) return done(new Error("private"));
      done(null, usable);
    });
  }

  // A lookup that answers only with the addresses already resolved and judged.
  function pinned(addresses) {
    return (hostname, options, callback) => {
      const reply = typeof options === "function" ? options : callback;
      if (options && typeof options === "object" && options.all) return reply(null, addresses);
      reply(null, addresses[0].address, addresses[0].family);
    };
  }

  function say(line) {
    process.stdout.write("polaris-egress: " + line + "\n");
  }

  function refuse(host, target) {
    say("blocked " + String(host).slice(0, 253) + ":" + target);
  }

  // -------------------------------------------------------------------------
  // A bound host: read here, the secret added, sent on verified
  // -------------------------------------------------------------------------

  const upstreamAgent = new https.Agent({ keepAlive: true, maxSockets: 64 });

  /** Where a request read on an intercepted connection goes, and with what. */
  function upstreamOptions(req, keepUpgrade) {
    const t = req.socket.polarisTarget;
    const headers = forwardable(req.headers, keepUpgrade);
    for (const secret of bound.get(t.host) || []) delete headers[secret.header];
    for (const secret of bound.get(t.host) || []) headers[secret.header] = secret.value;
    headers.host = t.port === 443 ? t.host : t.host + ":" + t.port;
    let pathname = req.url || "/";
    if (!pathname.startsWith("/")) {
      try { const url = new URL(pathname); pathname = url.pathname + url.search; } catch (error) { pathname = "/"; }
    }
    return {
      host: t.host,
      lookup: pinned(t.addresses),
      autoSelectFamily: true,
      port: t.port,
      servername: t.host,
      method: req.method,
      path: pathname,
      headers: headers,
      setHost: false,
      // The real host, checked against the public authorities and its own
      // name, the way any client checks it. Never relaxed.
      rejectUnauthorized: true,
      agent: keepUpgrade ? false : upstreamAgent
    };
  }

  function upstreamFailed(t, error) {
    const code = error && error.code ? String(error.code) : "error";
    const certificate = /CERT|SELF_SIGNED|UNABLE_TO|ALTNAME|HOSTNAME|SIGNATURE/i.test(code);
    say((certificate ? "refused " : "failed ") + t.host + ":" + t.port + (certificate ? " (its certificate is not valid for it)" : ""));
    return certificate;
  }

  const reader = http.createServer((req, res) => {
    const t = req.socket.polarisTarget;
    const upstream = https.request(upstreamOptions(req, false));
    upstream.on("response", (answer) => {
      res.writeHead(answer.statusCode || 502, answer.statusMessage, forwardable(answer.headers, false));
      answer.pipe(res);
    });
    upstream.on("error", (error) => {
      const certificate = upstreamFailed(t, error);
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain", "x-polaris-egress": certificate ? "untrusted-certificate" : "unreachable" });
        res.end(certificate ? "polaris: " + t.host + " did not present a valid certificate for its name\n" : "polaris: " + t.host + " could not be reached\n");
      } else res.destroy();
    });
    upstream.setTimeout(IDLE_MS, () => upstream.destroy());
    req.pipe(upstream);
  });
  reader.on("upgrade", (req, socket, head) => {
    const t = req.socket.polarisTarget;
    socket.on("error", () => socket.destroy());
    const upstream = https.request(upstreamOptions(req, true));
    upstream.on("upgrade", (answer, upstreamSocket, upstreamHead) => {
      let lines = "HTTP/1.1 " + answer.statusCode + " " + (answer.statusMessage || "") + "\r\n";
      for (let i = 0; i < answer.rawHeaders.length; i += 2) lines += answer.rawHeaders[i] + ": " + answer.rawHeaders[i + 1] + "\r\n";
      socket.write(lines + "\r\n");
      if (upstreamHead && upstreamHead.length) socket.write(upstreamHead);
      if (head && head.length) upstreamSocket.write(head);
      upstreamSocket.on("error", () => socket.destroy());
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });
    upstream.on("response", (answer) => {
      let lines = "HTTP/1.1 " + answer.statusCode + " " + (answer.statusMessage || "") + "\r\nconnection: close\r\n";
      for (let i = 0; i < answer.rawHeaders.length; i += 2) {
        if (HOP.includes(answer.rawHeaders[i].toLowerCase())) continue;
        lines += answer.rawHeaders[i] + ": " + answer.rawHeaders[i + 1] + "\r\n";
      }
      socket.write(lines + "\r\n");
      answer.pipe(socket);
    });
    upstream.on("error", (error) => {
      upstreamFailed(t, error);
      socket.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n");
    });
    upstream.end();
  });
  reader.on("clientError", (error, socket) => socket.destroy());

  function intercept(client, head, host, target, addresses) {
    if (head && head.length) client.unshift(head);
    const secure = new tls.TLSSocket(client, {
      isServer: true,
      secureContext: contextFor(host),
      ALPNProtocols: ["http/1.1"]
    });
    secure.polarisTarget = { host: host, port: target, addresses: addresses };
    secure.on("error", () => { secure.destroy(); client.destroy(); });
    secure.setTimeout(IDLE_MS, () => secure.destroy());
    reader.emit("connection", secure);
  }

  // -------------------------------------------------------------------------
  // The proxy
  // -------------------------------------------------------------------------

  const server = http.createServer((req, res) => {
    if (req.url === CA_PATH) {
      // The authority's certificate, which is public: the session's boot
      // fetches it to trust the proxy for the bound hosts.
      if (!ca) { res.writeHead(404, { "content-type": "text/plain" }).end("polaris: this proxy reads no host\n"); return; }
      res.writeHead(200, { "content-type": "application/x-pem-file", "cache-control": "no-store" }).end(ca.cert);
      return;
    }
    let url;
    try { url = new URL(req.url); } catch (error) { res.writeHead(400).end(); return; }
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
    resolve(host, kind, (error, addresses) => {
      if (error) { res.writeHead(502, { "content-type": "text/plain" }).end("polaris: " + host + " could not be reached\n"); return; }
      const headers = forwardable(req.headers, false);
      // The host that was allowed is the host asked: a Host header of another
      // name would reach whatever else shares the allowed name's address.
      headers.host = url.host;
      const upstream = http.request({ host: host, lookup: pinned(addresses), autoSelectFamily: true, port: target, method: req.method, path: url.pathname + url.search, headers: headers, setHost: false });
      upstream.on("response", (answer) => { res.writeHead(answer.statusCode || 502, forwardable(answer.headers, false)); answer.pipe(res); });
      upstream.on("error", () => { if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); });
      upstream.setTimeout(IDLE_MS, () => upstream.destroy());
      req.pipe(upstream);
    });
  });

  server.on("connect", (req, client, head) => {
    const split = splitTarget(req.url, 443);
    const host = String(split[0]).toLowerCase().replace(/\.$/, "");
    const target = split[1];
    client.on("error", () => client.destroy());
    const kind = allowed(host, target);
    if (!kind) {
      refuse(host, target);
      client.end("HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nx-polaris-egress: blocked\r\nconnection: close\r\n\r\npolaris: this environment does not allow " + host + "\n");
      return;
    }
    resolve(host, kind, (error, addresses) => {
      if (error) { client.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n"); return; }
      if (bound.has(host)) {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        intercept(client, head, host, target, addresses);
        return;
      }
      const upstream = net.connect({ host: host, lookup: pinned(addresses), autoSelectFamily: true, port: target });
      upstream.setTimeout(IDLE_MS, () => { upstream.destroy(); client.destroy(); });
      client.setTimeout(IDLE_MS, () => { upstream.destroy(); client.destroy(); });
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        const join = () => { upstream.pipe(client); client.pipe(upstream); };
        // A restricted environment's tunnel to 443 must be TLS for the host it
        // was allowed: a hello naming another server would reach whatever else
        // shares the allowed name's address (a CDN's other customers). What is
        // inside the TLS is never read, so a Host header inside it is out of
        // reach here. An open policy, and a host trusted on its own port (this
        // Polaris, an endpoint the agent was given, possibly listed by its
        // address), are not checked.
        if (open || kind === "trusted" || target !== 443) {
          if (head && head.length) upstream.write(head);
          join();
          return;
        }
        let held = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
        const decide = () => {
          const hello = helloName(held);
          if (!hello.done && held.length < HELLO_MOST) return false;
          client.removeListener("data", more);
          if (!hello.done || !hello.tls || (hello.name !== null && hello.name !== host)) {
            refuse(host, target);
            client.destroy();
            upstream.destroy();
            return true;
          }
          client.pause();
          upstream.write(held);
          join();
          client.resume();
          return true;
        };
        const more = (chunk) => {
          held = Buffer.concat([held, chunk]);
          decide();
        };
        if (!decide()) client.on("data", more);
      });
      upstream.on("error", () => { if (!client.destroyed) client.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n"); });
      client.on("close", () => upstream.destroy());
    });
  });

  server.maxConnections = 1024;
  server.on("clientError", (error, socket) => socket.destroy());
  server.listen(port, process.env.POLARIS_EGRESS_BIND || "0.0.0.0", () => {
    if (interceptHosts.length > 0) say("adds the secrets of " + interceptHosts.length + " host(s): " + interceptHosts.join(", "));
    say("listening on " + port);
  });
}

if (require.main === module) main();
else module.exports = { mintCa: mintCa, mintLeaf: mintLeaf, keyPair: keyPair, certificate: certificate, isPrivate: isPrivate, helloName: helloName };
`;

/**
 * The proxy, its policy and its secrets as the variables its container starts
 * from. A null policy is an open one: every host tunneled, as the container
 * would reach it by itself, which only an environment with full network
 * access and network secrets runs. The secrets go here and nowhere else.
 */
export function egressProxyEnv(policy: unknown, secrets: readonly InjectedHeader[] = []): Record<string, string> {
    return {
        POLARIS_EGRESS_PROXY: Buffer.from(EGRESS_PROXY_SCRIPT, "utf8").toString("base64"),
        POLARIS_EGRESS_POLICY: Buffer.from(JSON.stringify(policy ?? { open: true }), "utf8").toString("base64"),
        POLARIS_EGRESS_PORT: String(EGRESS_PROXY_PORT),
        ...(secrets.length > 0
            ? { POLARIS_EGRESS_SECRETS: Buffer.from(JSON.stringify(secrets), "utf8").toString("base64") }
            : {})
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
 *  fetch reads them too once told to. The proxy itself is never proxied, so
 *  the boot reaches it for its certificate authority. */
export function proxyVariables(proxyHost: string): Record<string, string> {
    const url = `http://${proxyHost}:${EGRESS_PROXY_PORT}`;
    const local = `localhost,127.0.0.1,::1,${proxyHost}`;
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

/** Where a session's boot fetches the proxy's certificate authority. */
export function egressCaUrl(proxyHost: string): string {
    return `http://${proxyHost}:${EGRESS_PROXY_PORT}${EGRESS_CA_PATH}`;
}
