package app.polaris.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.webkit.CookieManager;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * A Polaris reached on its bare public IP through an access link ({@link AccessLink}): the credential the link was
 * exchanged for, kept per address, sent with every request to that address, and the local CA the link named trusted
 * for that address alone.
 *
 * The credential is a secret, so it is kept the way {@link ChatKeyStore} keeps the chat key's device lock: sealed by an
 * AES-256-GCM key that lives in the Android Keystore, bound to the address (the origin is the GCM associated data).
 *
 * Native requests carry it as `X-Polaris-Ip-Access` ({@link #apply}). The page in the WebView cannot have a header
 * added to every request it makes, so it carries the same value the way a browser does, as the `polaris.ip_access`
 * cookie ({@link #giveCookie}), which the instance verifies exactly like the header.
 *
 * The CA pin is scoped to the one host its link named: everywhere else - and on that host whenever the system already
 * trusts the chain - verification is the system's own.
 */
final class IpAccess {
    private static final String FILE = "ip_access";
    private static final String STORE = "AndroidKeyStore";
    private static final String ALIAS = "polaris-ip-access-wrap";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;
    /** How long the WebView keeps the cookie: the credential's own lifetime on the instance (400 days). */
    private static final long COOKIE_MAX_AGE_S = 400L * 24 * 60 * 60;

    /** One address's credential, and its CA when the link carried one. */
    static final class Entry {
        final String credential;
        final String ca;

        Entry(String credential, String ca) {
            this.credential = credential;
            this.ca = ca;
        }
    }

    /** What text typed as an address came to: the address to go on with, or why the link did not open it. */
    static final class Typed {
        final String address;
        final String error;

        Typed(String address, String error) {
            this.address = address;
            this.error = error;
        }
    }

    /** Read once per run; every change goes through here. */
    private static Map<String, Entry> cache;
    /** Leaf certificates already checked against a pin this run, per host, for the WebView's own handshakes. */
    private static final Map<String, Set<String>> CHECKED_LEAVES = new HashMap<>();

    private IpAccess() {
    }

    /** The entry kept for the origin `address` belongs to, or null. */
    static synchronized Entry entryFor(Context context, String address) {
        String origin = ServerAddress.origin(address);
        return origin == null ? null : entries(context).get(origin);
    }

    /**
     * Text typed where an address goes: an access link is exchanged for its credential and read as its address;
     * anything else comes back as typed. Blocking: call it off the main thread.
     */
    static Typed fromTyped(Context context, String typed) {
        AccessLink link = AccessLink.parse(typed);
        if (link == null) return new Typed(typed, null);
        String error = redeem(context, link);
        return error == null ? new Typed(link.origin, null) : new Typed(null, error);
    }

    /**
     * Exchanges the link's token for the credential and keeps it. The words to show when that failed, else null.
     * Blocking. The token rides in the header for this one call: it is what lets the edge pass it.
     */
    static String redeem(Context context, AccessLink link) {
        Context app = context.getApplicationContext();
        Entry before = entries(app).get(link.origin);
        String ca = link.ca != null ? link.ca : before != null ? before.ca : null;
        String host = Uri.parse(link.origin).getHost();
        try {
            HttpURLConnection connection = open(link.origin + AccessLink.PATH, new Entry(link.token, ca));
            try {
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Accept", "application/json");
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setRequestProperty("User-Agent", AppAgent.of(app));
                connection.setDoOutput(true);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(new JSONObject().put("token", link.token).toString().getBytes(StandardCharsets.UTF_8));
                }
                int status = connection.getResponseCode();
                String body = read(status >= 400 ? connection.getErrorStream() : connection.getInputStream());
                String credential = status == 200 ? AccessLink.credentialFrom(body) : null;
                if (credential != null) {
                    keep(app, link.origin, new Entry(credential, ca));
                    return null;
                }
                String said = said(body);
                return said != null ? said : app.getString(R.string.access_link_refused);
            } finally {
                connection.disconnect();
            }
        } catch (SSLHandshakeException untrusted) {
            return app.getString(R.string.access_link_certificate, host);
        } catch (IOException | JSONException unreachable) {
            return app.getString(R.string.access_link_unreachable, host);
        }
    }

    /**
     * A request to an address reached by an access link carries its credential, and trusts the CA its link named on
     * that host only. Anything else is left exactly as it was.
     */
    static void apply(Context context, HttpURLConnection connection) {
        Entry entry = entryFor(context, connection.getURL().toString());
        if (entry != null) prepare(connection, entry);
    }

    /** The domain to offer instead of `origin`, or null. Blocking; asked only of an address kept here. */
    static String domainOffer(Context context, String origin) {
        Entry entry = entryFor(context, origin);
        if (entry == null) return null;
        try {
            HttpURLConnection connection = open(origin + AccessLink.PATH, entry);
            try {
                connection.setRequestProperty("Accept", "application/json");
                connection.setRequestProperty("User-Agent", AppAgent.of(context));
                if (connection.getResponseCode() != 200) return null;
                return AccessLink.domainToOffer(origin, AccessLink.domainFrom(read(connection.getInputStream())));
            } finally {
                connection.disconnect();
            }
        } catch (IOException unreachable) {
            return null;
        }
    }

    /** Puts the credential where the page in the WebView sends it from: the cookie a browser would hold. */
    static void giveCookie(Context context, ServerStore.Host host) {
        Entry entry = entryFor(context, host.origin);
        if (entry == null) return;
        CookieManager jar = HostProfiles.cookies(host);
        jar.setCookie(host.origin, AccessLink.COOKIE + "=" + entry.credential + "; Path=/; Secure; Max-Age="
                + COOKIE_MAX_AGE_S + "; SameSite=Lax");
    }

    /**
     * Whether the WebView may accept `leaf` on `host` despite an unknown authority: only on a host whose link named a
     * CA, and only the very certificate a native handshake on that host verified against the pin (the WebView does not
     * hand the rest of the chain over). Blocking: call it off the main thread.
     */
    static boolean pageMayTrust(Context context, String url, X509Certificate leaf) {
        Uri uri = Uri.parse(url);
        String host = uri.getHost();
        Entry entry = entryFor(context, url);
        if (host == null || leaf == null || entry == null || entry.ca == null) return false;
        String presented;
        try {
            presented = AccessLink.hex(MessageDigest.getInstance("SHA-256").digest(leaf.getEncoded()));
        } catch (GeneralSecurityException failed) {
            return false;
        }
        synchronized (CHECKED_LEAVES) {
            Set<String> known = CHECKED_LEAVES.get(host);
            if (known != null && known.contains(presented)) return true;
        }
        int port = uri.getPort();
        String origin = "https://" + host + (port == -1 || port == 443 ? "" : ":" + port);
        try {
            HttpURLConnection connection = open(origin + "/api/polaris/identity", entry);
            try {
                connection.connect();
                Certificate[] chain = ((HttpsURLConnection) connection).getServerCertificates();
                if (chain.length == 0) return false;
                String verified = AccessLink.hex(MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded()));
                synchronized (CHECKED_LEAVES) {
                    Set<String> known = CHECKED_LEAVES.get(host);
                    if (known == null) CHECKED_LEAVES.put(host, known = new HashSet<>());
                    known.add(verified);
                }
                return verified.equals(presented);
            } finally {
                connection.disconnect();
            }
        } catch (IOException | GeneralSecurityException | ClassCastException failed) {
            return false;
        }
    }

    /** The leaf the WebView was shown, from its SslCertificate. */
    static X509Certificate leafOf(android.net.http.SslCertificate certificate) {
        if (certificate == null) return null;
        if (Build.VERSION.SDK_INT >= 29) return certificate.getX509Certificate();
        // Before Android 10 the certificate's DER is only reachable through its saved state.
        byte[] der = android.net.http.SslCertificate.saveState(certificate).getByteArray("x509-certificate");
        if (der == null) return null;
        try {
            return (X509Certificate) CertificateFactory.getInstance("X.509")
                    .generateCertificate(new ByteArrayInputStream(der));
        } catch (CertificateException | ClassCastException unreadable) {
            return null;
        }
    }

    /** Forgets what is kept for an address (a host removed from the phone). */
    static synchronized void forget(Context context, String origin) {
        Map<String, Entry> all = entries(context);
        if (all.remove(origin) == null) return;
        prefs(context).edit().remove(origin).apply();
    }

    private static HttpURLConnection open(String address, Entry entry) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(10_000);
        connection.setReadTimeout(10_000);
        connection.setUseCaches(false);
        prepare(connection, entry);
        return connection;
    }

    private static void prepare(HttpURLConnection connection, Entry entry) {
        connection.setRequestProperty(AccessLink.HEADER, entry.credential);
        if (entry.ca != null && connection instanceof HttpsURLConnection) {
            SSLSocketFactory pinned = pinnedFactory(entry.ca);
            if (pinned != null) ((HttpsURLConnection) connection).setSSLSocketFactory(pinned);
        }
    }

    /** Sockets that trust what the system trusts, and besides that a chain ending in the CA whose SHA-256 is `pin`. */
    private static SSLSocketFactory pinnedFactory(String pin) {
        try {
            TrustManagerFactory system = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            system.init((KeyStore) null);
            X509TrustManager usual = firstX509(system.getTrustManagers());
            if (usual == null) return null;
            SSLContext context = SSLContext.getInstance("TLS");
            context.init(null, new TrustManager[] {new PinnedTrust(usual, pin)}, null);
            return context.getSocketFactory();
        } catch (GeneralSecurityException unavailable) {
            return null;
        }
    }

    private static X509TrustManager firstX509(TrustManager[] managers) {
        for (TrustManager manager : managers) {
            if (manager instanceof X509TrustManager) return (X509TrustManager) manager;
        }
        return null;
    }

    /**
     * The system's verdict first. When the system refuses, the chain is accepted only if one of the certificates the
     * server sent after its leaf is a CA whose SHA-256 is the pin, and the chain from the leaf up to it validates with
     * that CA as the only trust anchor (signatures, dates, CA constraints - the platform's own path validation). The
     * host name is still checked by the connection's usual verifier.
     */
    private static final class PinnedTrust implements X509TrustManager {
        private final X509TrustManager usual;
        private final String pin;

        PinnedTrust(X509TrustManager usual, String pin) {
            this.usual = usual;
            this.pin = pin;
        }

        @Override
        public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            usual.checkClientTrusted(chain, authType);
        }

        @Override
        public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
            int anchor = -1;
            try {
                usual.checkServerTrusted(chain, authType);
                return;
            } catch (CertificateException refused) {
                if (chain == null || chain.length < 2) throw refused;
                for (int i = 1; i < chain.length && anchor < 0; i++) {
                    if (chain[i].getBasicConstraints() >= 0 && pin.equals(sha256(chain[i]))) anchor = i;
                }
                if (anchor < 0) throw refused;
            }
            try {
                KeyStore only = KeyStore.getInstance(KeyStore.getDefaultType());
                only.load(null, null);
                only.setCertificateEntry("pin", chain[anchor]);
                TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
                factory.init(only);
                X509TrustManager pinned = firstX509(factory.getTrustManagers());
                if (pinned == null) throw new CertificateException("no trust manager");
                X509Certificate[] path = new X509Certificate[anchor + 1];
                System.arraycopy(chain, 0, path, 0, anchor + 1);
                pinned.checkServerTrusted(path, authType);
            } catch (GeneralSecurityException | IOException failed) {
                if (failed instanceof CertificateException) throw (CertificateException) failed;
                throw new CertificateException(failed);
            }
        }

        @Override
        public X509Certificate[] getAcceptedIssuers() {
            return usual.getAcceptedIssuers();
        }

        private static String sha256(X509Certificate certificate) throws CertificateException {
            try {
                return AccessLink.hex(MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded()));
            } catch (GeneralSecurityException failed) {
                throw new CertificateException(failed);
            }
        }
    }

    private static synchronized void keep(Context context, String origin, Entry entry) {
        String sealed = seal(origin, entry);
        if (sealed == null) return;
        entries(context).put(origin, entry);
        prefs(context).edit().putString(origin, sealed).apply();
    }

    private static synchronized Map<String, Entry> entries(Context context) {
        if (cache != null) return cache;
        Map<String, Entry> read = new HashMap<>();
        SharedPreferences prefs = prefs(context);
        Iterator<? extends Map.Entry<String, ?>> stored = prefs.getAll().entrySet().iterator();
        while (stored.hasNext()) {
            Map.Entry<String, ?> item = stored.next();
            if (!(item.getValue() instanceof String)) continue;
            Entry entry = unseal(item.getKey(), (String) item.getValue());
            if (entry != null) read.put(item.getKey(), entry);
        }
        cache = read;
        return cache;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    private static String seal(String origin, Entry entry) {
        try {
            JSONObject json = new JSONObject().put("credential", entry.credential);
            if (entry.ca != null) json.put("ca", entry.ca);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
            byte[] sealed = cipher.doFinal(json.toString().getBytes(StandardCharsets.UTF_8));
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length != IV_BYTES) return null;
            byte[] out = new byte[IV_BYTES + sealed.length];
            System.arraycopy(iv, 0, out, 0, IV_BYTES);
            System.arraycopy(sealed, 0, out, IV_BYTES, sealed.length);
            return Base64.getEncoder().encodeToString(out);
        } catch (GeneralSecurityException | JSONException failed) {
            return null;
        }
    }

    /** A sealed entry read back, or null when it does not open (another install's key, or a damaged file). */
    private static Entry unseal(String origin, String sealed) {
        try {
            byte[] raw = Base64.getDecoder().decode(sealed);
            if (raw.length <= IV_BYTES + TAG_BITS / 8) return null;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(TAG_BITS, raw, 0, IV_BYTES));
            cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
            JSONObject json = new JSONObject(new String(cipher.doFinal(raw, IV_BYTES, raw.length - IV_BYTES),
                    StandardCharsets.UTF_8));
            String credential = AccessLink.credentialFrom(json.toString());
            String ca = json.optString("ca", "");
            return credential == null ? null : new Entry(credential, ca.matches("[0-9a-f]{64}") ? ca : null);
        } catch (GeneralSecurityException | JSONException | IllegalArgumentException failed) {
            return null;
        }
    }

    private static synchronized SecretKey key() throws GeneralSecurityException {
        try {
            KeyStore store = KeyStore.getInstance(STORE);
            store.load(null);
            KeyStore.Entry entry = store.getEntry(ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        } catch (IOException failed) {
            throw new GeneralSecurityException(failed);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build());
        return generator.generateKey();
    }

    private static String read(InputStream stream) throws IOException {
        if (stream == null) return null;
        try (InputStream in = stream) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[1024];
            int count;
            while ((count = in.read(buffer)) != -1) {
                if (out.size() + count > 16 * 1024) return null;
                out.write(buffer, 0, count);
            }
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    /** The instance's own sentence when it sent one. */
    private static String said(String body) {
        try {
            String error = body == null ? "" : new JSONObject(body).optString("error", "");
            return error.isEmpty() ? null : error.length() > 200 ? error.substring(0, 200) : error;
        } catch (JSONException notJson) {
            return null;
        }
    }
}
