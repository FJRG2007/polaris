package app.polaris.mobile;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.junit.Test;

public class SealedFileTest {
    // Sealed by `@polaris/chat-crypto/file-content` sealFile, the page's own code, over "Opens only in the phone app".
    private static final String KEY = "c3MlAeO2VBGxtnfheX3LbUW-RvbUoVqkQZAdzvBg5ec";
    private static final String DIGEST = "DV86hraDdE0_vjsYWj0lhl4zX-TGL-g0IHoGnoi_9VY";
    private static final String SEALED = "AawRrZhnYgQTbd2a6OUngZ6a6miKpWE1g2TLQoiUvAkds_aZ3_I9GD7H3TA";

    private static byte[] url(String value) {
        return Base64.getUrlDecoder().decode(value);
    }

    private static String url(byte[] value) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value);
    }

    /** The page's sealing, written out from the format, for a file longer than one chunk. */
    private static byte[] seal(byte[] key, byte[] plain) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(SealedFile.VERSION);
        int chunks = Math.max(1, (plain.length + SealedFile.CHUNK_BYTES - 1) / SealedFile.CHUNK_BYTES);
        for (int index = 0; index < chunks; index++) {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"),
                    new GCMParameterSpec(128, SealedFile.nonce(index, index == chunks - 1)));
            cipher.updateAAD(SealedFile.aad());
            int from = index * SealedFile.CHUNK_BYTES;
            out.write(cipher.doFinal(plain, from, Math.min(SealedFile.CHUNK_BYTES, plain.length - from)));
        }
        return out.toByteArray();
    }

    @Test
    public void opensWhatThePageSealed() throws Exception {
        byte[] plain = SealedFile.open(KEY, url(SEALED), DIGEST);
        assertArrayEquals("Opens only in the phone app".getBytes(StandardCharsets.UTF_8), plain);
    }

    @Test
    public void opensAFileOfSeveralChunks() throws Exception {
        byte[] key = new byte[32];
        Arrays.fill(key, (byte) 7);
        byte[] plain = new byte[SealedFile.CHUNK_BYTES * 2 + 5];
        for (int at = 0; at < plain.length; at++) plain[at] = (byte) (at % 251);
        String digest = url(MessageDigest.getInstance("SHA-256").digest(plain));
        assertArrayEquals(plain, SealedFile.open(url(key), seal(key, plain), digest));
    }

    @Test
    public void refusesACutBlobAnotherDigestOrAnotherKey() throws Exception {
        byte[] key = new byte[32];
        byte[] plain = new byte[SealedFile.CHUNK_BYTES * 2];
        String digest = url(MessageDigest.getInstance("SHA-256").digest(plain));
        byte[] sealed = seal(key, plain);
        // Cut at a chunk boundary: the last chunk left is not the one flagged last.
        byte[] cut = Arrays.copyOf(sealed, 1 + SealedFile.CHUNK_BYTES + 16);
        assertThrows(SealedFile.Unopenable.class, () -> SealedFile.open(url(key), cut, digest));
        assertThrows(SealedFile.Unopenable.class, () -> SealedFile.open(KEY, url(SEALED), url(new byte[32])));
        byte[] other = new byte[32];
        other[0] = 1;
        assertThrows(SealedFile.Unopenable.class, () -> SealedFile.open(url(other), url(SEALED), DIGEST));
        byte[] flipped = url(SEALED);
        flipped[5] ^= 1;
        assertThrows(SealedFile.Unopenable.class, () -> SealedFile.open(KEY, flipped, DIGEST));
    }

    @Test
    public void takesOnlyAKeyDigestAndTypeItCanUse() {
        assertTrue(SealedFile.wellFormed(KEY, DIGEST, "image/jpeg"));
        assertTrue(SealedFile.wellFormed(KEY, DIGEST, "text/plain"));
        assertTrue(SealedFile.wellFormed(KEY, DIGEST, "video/mp4"));
        assertTrue(SealedFile.wellFormed(KEY, DIGEST, "audio/webm;codecs=opus"));
        assertFalse(SealedFile.wellFormed(KEY, DIGEST, "application/pdf"));
        assertFalse(SealedFile.wellFormed(KEY.substring(1), DIGEST, "image/jpeg"));
        assertFalse(SealedFile.wellFormed(KEY, null, "image/jpeg"));
        assertFalse(SealedFile.wellFormed(KEY, DIGEST, null));
    }
}
