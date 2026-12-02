package app.polaris.mobile;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * A chat file sealed in the browser (`@polaris/chat-crypto/file-content`), opened on this phone for the view-once screen.
 * The format, byte for byte as the page seals it:
 *
 * <pre>
 *     sealed  = version(1) || chunk_0 || ... || chunk_n
 *     chunk_i = AES-256-GCM(key, nonce_i, plain[i * 64 KiB, 64 KiB], aad = version || "polaris/chat-e2ee/file/v1")
 *     nonce_i = 0^7 || uint32_be(i) || last(1)
 * </pre>
 *
 * and the SHA-256 of the clear bytes checked against the one the message named. Every failure is the same one.
 */
final class SealedFile {
    static final int VERSION = 1;
    static final int KEY_BYTES = 32;
    static final int DIGEST_BYTES = 32;
    static final int CHUNK_BYTES = 64 * 1024;
    private static final int TAG_BYTES = 16;
    private static final byte[] LABEL = "polaris/chat-e2ee/file/v1".getBytes(StandardCharsets.US_ASCII);

    private SealedFile() {
    }

    /** Thrown for anything that does not open: a wrong key, a cut or swapped blob, another file. */
    static final class Unopenable extends Exception {
        Unopenable() {
            super("The file could not be opened");
        }
    }

    /** Whether the page handed over a key, a digest and a type this screen can use. */
    static boolean wellFormed(String key, String digest, String type) {
        return decoded(key, KEY_BYTES) != null
                && decoded(digest, DIGEST_BYTES) != null
                && type != null
                && type.length() <= 200
                && type.matches("(?i)((image|video|audio)/[a-z0-9.+-]+|text/plain)(\\s*;.*)?");
    }

    private static byte[] decoded(String value, int length) {
        if (value == null || value.length() > 64) return null;
        try {
            byte[] bytes = Base64.getUrlDecoder().decode(value);
            return bytes.length == length ? bytes : null;
        } catch (IllegalArgumentException unreadable) {
            return null;
        }
    }

    static byte[] nonce(int index, boolean last) {
        return ByteBuffer.allocate(12).putInt(7, index).put(11, (byte) (last ? 1 : 0)).array();
    }

    static byte[] aad() {
        byte[] out = new byte[1 + LABEL.length];
        out[0] = VERSION;
        System.arraycopy(LABEL, 0, out, 1, LABEL.length);
        return out;
    }

    /** The clear bytes of `sealed`, opened with the base64url key and checked against the base64url digest. */
    static byte[] open(String key, byte[] sealed, String digest) throws Unopenable {
        byte[] secret = decoded(key, KEY_BYTES);
        byte[] expected = decoded(digest, DIGEST_BYTES);
        if (secret == null || expected == null || sealed.length < 1 + TAG_BYTES || sealed[0] != VERSION) {
            throw new Unopenable();
        }
        try {
            SecretKeySpec spec = new SecretKeySpec(secret, "AES");
            byte[] additional = aad();
            int body = sealed.length - 1;
            int sealedChunk = CHUNK_BYTES + TAG_BYTES;
            int chunks = (body + sealedChunk - 1) / sealedChunk;
            byte[] out = new byte[body - chunks * TAG_BYTES];
            int at = 0;
            for (int index = 0; index < chunks; index++) {
                int from = 1 + index * sealedChunk;
                int length = Math.min(sealedChunk, sealed.length - from);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, spec,
                        new GCMParameterSpec(TAG_BYTES * 8, nonce(index, index == chunks - 1)));
                cipher.updateAAD(additional);
                byte[] opened = cipher.doFinal(sealed, from, length);
                System.arraycopy(opened, 0, out, at, opened.length);
                at += opened.length;
            }
            if (at != out.length) throw new Unopenable();
            byte[] actual = MessageDigest.getInstance("SHA-256").digest(out);
            if (!MessageDigest.isEqual(actual, expected)) {
                Arrays.fill(out, (byte) 0);
                throw new Unopenable();
            }
            return out;
        } catch (GeneralSecurityException | IllegalArgumentException | IndexOutOfBoundsException failed) {
            throw new Unopenable();
        } finally {
            Arrays.fill(secret, (byte) 0);
        }
    }
}
