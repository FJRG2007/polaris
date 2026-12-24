package app.polaris.mobile;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * An access link pasted as the address of a Polaris, the same reading as the desktop app's
 * (clients/desktop/src/shared/access-link.ts) - keep the two in step.
 *
 * A Polaris with no domain yet is reached on its server's bare public IP, and that address refuses anything that does
 * not carry an access credential. An administrator creates an access link for it in Admin > Domains:
 *
 *     https://203.0.113.10/oauth/setup?access=&lt;token&gt;&amp;ca=&lt;sha256&gt;
 *
 * It is read as the address (the origin) plus the token, which the app exchanges once for the credential it then sends
 * with every request to that address (see {@link IpAccess}). `ca` is the SHA-256 of the instance's local CA: the
 * address only has the certificate that CA issued, and the link, which came from a signed-in administrator, is what
 * vouches for it. Pure, so it is tested off the phone.
 */
final class AccessLink {
    /** The header the credential travels in. */
    static final String HEADER = "X-Polaris-Ip-Access";
    /** The cookie a browser keeps the same credential in; the page in the app's WebView carries it this way. */
    static final String COOKIE = "polaris.ip_access";
    /** Where the token is exchanged, and where the domain is asked for later. */
    static final String PATH = "/api/polaris/ip-access";

    private static final Pattern TOKEN =
            Pattern.compile("^a1\\.\\d{1,15}\\.\\d{1,15}\\.[A-Za-z0-9_-]{8,32}\\.[A-Za-z0-9_-]{43}$");
    private static final Pattern IPV4 = Pattern.compile("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$");
    private static final Pattern SHA256 = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern NAME =
            Pattern.compile("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$");

    /** `https://<address>[:port]`, the address to save. */
    final String origin;
    /** The link's token, exchanged once for the credential. */
    final String token;
    /** The local CA's SHA-256, lowercase hex, or null when the link carries none. */
    final String ca;

    private AccessLink(String origin, String token, String ca) {
        this.origin = origin;
        this.token = token;
        this.ca = ca;
    }

    /** The text as an access link, or null when it is anything else - an address included. */
    static AccessLink parse(String raw) {
        if (raw == null) return null;
        String text = raw.trim();
        if (text.isEmpty() || text.length() > 2048) return null;
        URI uri;
        try {
            uri = new URI(text);
        } catch (Exception malformed) {
            return null;
        }
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getRawUserInfo() != null) return null;
        if (!"/oauth/setup".equals(uri.getRawPath())) return null;
        String host = uri.getHost();
        if (host == null || !isIpv4(host)) return null;
        String token = param(uri.getRawQuery(), "access");
        if (token == null || !TOKEN.matcher(token).matches()) return null;
        String ca = param(uri.getRawQuery(), "ca");
        ca = ca == null ? null : ca.toLowerCase(Locale.ROOT);
        int port = uri.getPort();
        String origin = "https://" + host + (port == -1 || port == 443 ? "" : ":" + port);
        return new AccessLink(origin, token, ca != null && SHA256.matcher(ca).matches() ? ca : null);
    }

    /** Whether `host` is a bare IPv4 address. */
    static boolean isIpv4(String host) {
        if (host == null) return false;
        Matcher octets = IPV4.matcher(host);
        if (!octets.matches()) return false;
        for (int i = 1; i <= 4; i++) {
            if (Integer.parseInt(octets.group(i)) > 255) return false;
        }
        return true;
    }

    /** The credential `POST /api/polaris/ip-access` answered, or null when the reply is not that shape. */
    static String credentialFrom(String body) {
        JSONObject json = object(body);
        Object credential = json == null ? null : json.opt("credential");
        if (!(credential instanceof String)) return null;
        String value = (String) credential;
        return value.isEmpty() || value.length() > 512 || !printable(value) ? null : value;
    }

    /** The domain `GET /api/polaris/ip-access` answered, or null when it has none or the reply is not that shape. */
    static String domainFrom(String body) {
        JSONObject json = object(body);
        Object domain = json == null ? null : json.opt("domain");
        if (!(domain instanceof String)) return null;
        String value = ((String) domain).trim();
        return value.isEmpty() || value.length() > 253 ? null : value;
    }

    /**
     * The address to offer instead of `origin`: only when `origin` is a bare IPv4 address and the instance answered
     * with a public name of its own.
     */
    static String domainToOffer(String origin, String domain) {
        if (origin == null || domain == null || domain.isEmpty()) return null;
        String host;
        try {
            host = new URI(origin).getHost();
        } catch (Exception malformed) {
            return null;
        }
        if (!isIpv4(host)) return null;
        String name = domain.trim().toLowerCase(Locale.ROOT);
        if (name.endsWith(".")) name = name.substring(0, name.length() - 1);
        if (!NAME.matcher(name).matches() || IPV4.matcher(name).matches()) return null;
        return "https://" + name;
    }

    /** Lowercase hex, the way a pin is written. */
    static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return out.toString();
    }

    private static String param(String query, String name) {
        if (query == null) return null;
        for (String pair : query.split("&")) {
            int equals = pair.indexOf('=');
            String key = equals < 0 ? pair : pair.substring(0, equals);
            if (!key.equals(name)) continue;
            try {
                return URLDecoder.decode(equals < 0 ? "" : pair.substring(equals + 1), StandardCharsets.UTF_8.name());
            } catch (Exception malformed) {
                return null;
            }
        }
        return null;
    }

    /** A header value: visible ASCII only, so it can never break the request it rides in. */
    private static boolean printable(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 0x21 || c > 0x7e) return false;
        }
        return true;
    }

    private static JSONObject object(String body) {
        if (body == null) return null;
        try {
            return new JSONObject(body);
        } catch (Exception notJson) {
            return null;
        }
    }
}
