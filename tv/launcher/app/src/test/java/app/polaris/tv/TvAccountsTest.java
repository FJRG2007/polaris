package app.polaris.tv;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

public class TvAccountsTest {
    private static final Profiles.Profile ADULT = new Profiles.Profile("a1", "Sam", "blue", true, "");
    private static final Profiles.Profile KID = new Profiles.Profile("k1", "Kid", "teal", true, "", true, null);

    @Test
    public void unsetChoiceIsTheTvAccountForAnAdultAndNoneForAKid() {
        assertEquals(TvAccounts.Mode.SHARED, TvAccounts.mode(ADULT, null));
        assertEquals(TvAccounts.Mode.NONE, TvAccounts.mode(KID, null));
        assertEquals(TvAccounts.Mode.SHARED, TvAccounts.mode(ADULT, "garbage"));
        assertEquals(TvAccounts.Mode.NONE, TvAccounts.mode(KID, "garbage"));
    }

    @Test
    public void aStoredChoiceWins() {
        assertEquals(TvAccounts.Mode.OWN, TvAccounts.mode(ADULT, "OWN"));
        assertEquals(TvAccounts.Mode.NONE, TvAccounts.mode(ADULT, "NONE"));
        assertEquals(TvAccounts.Mode.SHARED, TvAccounts.mode(KID, "SHARED"));
    }

    @Test
    public void slotFollowsTheChoice() {
        assertEquals("a1", TvAccounts.slot(ADULT, TvAccounts.Mode.OWN));
        assertEquals(TvAccounts.SHARED, TvAccounts.slot(ADULT, TvAccounts.Mode.SHARED));
        assertNull(TvAccounts.slot(ADULT, TvAccounts.Mode.NONE));
        assertEquals(TvAccounts.SHARED, TvAccounts.slot(null, TvAccounts.Mode.SHARED));
    }

    @Test
    public void deviceWorkPrefersTheTvAccountThenTheActiveOneThenAny() {
        assertEquals("", TvAccounts.deviceSlot("a1", Arrays.asList("", "a1")));
        assertEquals("a1", TvAccounts.deviceSlot("a1", Arrays.asList("b2", "a1")));
        assertEquals("b2", TvAccounts.deviceSlot(null, Arrays.asList("b2")));
        assertNull(TvAccounts.deviceSlot("a1", Collections.<String>emptyList()));
    }

    @Test
    public void theTvAccountKeepsTheNamesUsedBeforeSlots() {
        assertEquals("polaris", TvAccounts.scoped("polaris", TvAccounts.SHARED));
        assertEquals("polaris_a1", TvAccounts.scoped("polaris", "a1"));
    }
}
