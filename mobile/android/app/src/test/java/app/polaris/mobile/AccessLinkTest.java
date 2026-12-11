package app.polaris.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** The same cases as the desktop app's test/shared/access-link.test.ts, so the two read a link alike. */
public class AccessLinkTest {
    private static final String TOKEN = "a1.1767225600000.1798761600000.Xk3pQ9vT." + repeat('A', 43);
    private static final String CA = repeat('a', 64);

    private static String repeat(char c, int count) {
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < count; i++) out.append(c);
        return out.toString();
    }

    @Test
    public void readsTheAddressTheTokenAndTheCa() {
        AccessLink link = AccessLink.parse("  https://203.0.113.10/oauth/setup?access=" + TOKEN + "&ca=" + CA.toUpperCase() + " ");
        assertEquals("https://203.0.113.10", link.origin);
        assertEquals(TOKEN, link.token);
        assertEquals(CA, link.ca);
    }

    @Test
    public void keepsAnUnusualPortAndDropsTheUsualOne() {
        assertEquals("https://203.0.113.10:8443",
                AccessLink.parse("https://203.0.113.10:8443/oauth/setup?access=" + TOKEN).origin);
        assertEquals("https://203.0.113.10", AccessLink.parse("https://203.0.113.10:443/oauth/setup?access=" + TOKEN).origin);
    }

    @Test
    public void aMalformedCaIsLeftOutNotTheLink() {
        AccessLink link = AccessLink.parse("https://203.0.113.10/oauth/setup?access=" + TOKEN + "&ca=nothex");
        assertEquals(TOKEN, link.token);
        assertNull(link.ca);
    }

    @Test
    public void anythingElseIsNotALink() {
        assertNull(AccessLink.parse(null));
        assertNull(AccessLink.parse(""));
        assertNull(AccessLink.parse("polaris.example.com"));
        assertNull(AccessLink.parse("https://203.0.113.10"));
        assertNull(AccessLink.parse("http://203.0.113.10/oauth/setup?access=" + TOKEN));
        assertNull(AccessLink.parse("https://polaris.example.com/oauth/setup?access=" + TOKEN));
        assertNull(AccessLink.parse("https://203.0.113.300/oauth/setup?access=" + TOKEN));
        assertNull(AccessLink.parse("https://user:pass@203.0.113.10/oauth/setup?access=" + TOKEN));
        assertNull(AccessLink.parse("https://203.0.113.10/other?access=" + TOKEN));
        assertNull(AccessLink.parse("https://203.0.113.10/oauth/setup?access=short"));
        assertNull(AccessLink.parse("https://203.0.113.10/oauth/setup"));
    }

    @Test
    public void readsOnlyTheRepliesShape() {
        assertEquals("v2.1.abc.def", AccessLink.credentialFrom("{\"credential\":\"v2.1.abc.def\",\"maxAgeSeconds\":1}"));
        assertNull(AccessLink.credentialFrom("{\"credential\":\"\"}"));
        assertNull(AccessLink.credentialFrom("{\"credential\":\"two words\"}"));
        assertNull(AccessLink.credentialFrom("{\"credential\":\"line\\nbreak\"}"));
        assertNull(AccessLink.credentialFrom("{\"error\":\"expired\"}"));
        assertNull(AccessLink.credentialFrom("not json"));
        assertEquals("polaris.example.com", AccessLink.domainFrom("{\"domain\":\" polaris.example.com \"}"));
        assertNull(AccessLink.domainFrom("{\"domain\":null}"));
        assertNull(AccessLink.domainFrom(null));
    }

    @Test
    public void offersADomainOnlyForAnIpAddress() {
        assertEquals("https://polaris.example.com", AccessLink.domainToOffer("https://203.0.113.10", "Polaris.Example.com."));
        assertNull(AccessLink.domainToOffer("https://polaris.example.com", "other.example.com"));
        assertNull(AccessLink.domainToOffer("https://203.0.113.10", null));
        assertNull(AccessLink.domainToOffer("https://203.0.113.10", "203.0.113.11"));
        assertNull(AccessLink.domainToOffer("https://203.0.113.10", "localhost"));
        assertNull(AccessLink.domainToOffer("https://203.0.113.10", "bad_name.example.com"));
    }

    @Test
    public void tellsAnIpv4AddressFromAName() {
        assertTrue(AccessLink.isIpv4("203.0.113.10"));
        assertFalse(AccessLink.isIpv4("203.0.113.256"));
        assertFalse(AccessLink.isIpv4("polaris.example.com"));
        assertFalse(AccessLink.isIpv4(null));
    }

    @Test
    public void writesAPinAsLowercaseHex() {
        assertEquals("00ff10", AccessLink.hex(new byte[] {0, (byte) 0xff, 0x10}));
    }
}
