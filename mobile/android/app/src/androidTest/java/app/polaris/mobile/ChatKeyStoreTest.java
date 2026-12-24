package app.polaris.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.security.KeyStore;
import java.util.Base64;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * The chat key's device lock in the real Android Keystore, on an emulator: what the page seals opens again, only for
 * the server it was sealed for, never after a byte changed, and the key itself never leaves the Keystore.
 */
@RunWith(AndroidJUnit4.class)
public class ChatKeyStoreTest {
    private static final String ORIGIN = "https://polaris.example.test";

    private static String text(int bytes) {
        byte[] raw = new byte[bytes];
        for (int index = 0; index < bytes; index++) raw[index] = (byte) (index * 31 + 7);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
    }

    @Test
    public void opensWhatItSealedEvenFromAnotherInstance() {
        String lock = text(96);
        String sealed = new ChatKeyStore(ORIGIN).seal(lock);
        assertNotEquals("", sealed);
        assertEquals(lock, new ChatKeyStore(ORIGIN).open(sealed));
    }

    @Test
    public void sealsUnderAFreshIvEachTime() {
        ChatKeyStore store = new ChatKeyStore(ORIGIN);
        String lock = text(64);
        assertNotEquals(store.seal(lock), store.seal(lock));
    }

    @Test
    public void opensTheLongestValueItSeals() {
        ChatKeyStore store = new ChatKeyStore(ORIGIN);
        String longest = text(3072);
        assertEquals(4096, longest.length());
        String sealed = store.seal(longest);
        assertNotEquals("", sealed);
        assertEquals(longest, store.open(sealed));
    }

    @Test
    public void opensNothingForAnotherServer() {
        String sealed = new ChatKeyStore(ORIGIN).seal(text(64));
        assertEquals("", new ChatKeyStore("https://elsewhere.example.test").open(sealed));
    }

    @Test
    public void refusesEveryChangedByte() {
        ChatKeyStore store = new ChatKeyStore(ORIGIN);
        byte[] sealed = Base64.getUrlDecoder().decode(store.seal(text(48)));
        for (int at = 0; at < sealed.length; at++) {
            byte[] changed = sealed.clone();
            changed[at] ^= 1;
            assertEquals("byte " + at, "", store.open(Base64.getUrlEncoder().withoutPadding().encodeToString(changed)));
        }
        assertEquals("", store.open(Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[20])));
    }

    @Test
    public void refusesWhatIsNotItsText() {
        ChatKeyStore store = new ChatKeyStore(ORIGIN);
        assertEquals("", store.seal(null));
        assertEquals("", store.seal(""));
        assertEquals("", store.seal("not base64url!"));
        assertEquals("", store.seal(text(3073)));
        assertEquals("", store.open(null));
        assertEquals("", store.open("****"));
    }

    @Test
    public void keepsTheKeyInsideTheKeystore() throws Exception {
        new ChatKeyStore(ORIGIN).seal(text(16));
        KeyStore keystore = KeyStore.getInstance("AndroidKeyStore");
        keystore.load(null);
        assertTrue(keystore.containsAlias("polaris-chat-key-wrap"));
        KeyStore.Entry entry = keystore.getEntry("polaris-chat-key-wrap", null);
        assertTrue(entry instanceof KeyStore.SecretKeyEntry);
        // A Keystore key has no exportable bytes.
        assertEquals(null, ((KeyStore.SecretKeyEntry) entry).getSecretKey().getEncoded());
    }
}
