package app.polaris.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.util.Arrays;
import org.junit.Test;

public final class ControlsTest {
    private static final String ID = "0190a000-0000-7000-8000-000000000001";

    private static Controls.Control control(String kind, String state, String... actions) {
        return new Controls.Control(ID, kind, "x", state, false, Arrays.asList(actions));
    }

    @Test
    public void onePressDoesTheObviousThing() {
        assertEquals("turn-off", control("device", "on", "turn-on", "turn-off").primary());
        assertEquals("turn-on", control("device", "off", "turn-on", "turn-off").primary());
        assertEquals("unlock", control("device", "locked", "lock", "unlock", "open").primary());
        assertEquals("lock", control("device", "unlocked", "lock", "unlock").primary());
        assertEquals("open", control("device", null, "open").primary());
        assertEquals("turn-on", control("scene", "off", "turn-on", "turn-off").primary());
        assertNull(control("device", null).primary());
    }

    @Test
    public void aDoorLinkOnlyNamesAnEntry() {
        assertEquals(ID, Controls.readDoorLink(Controls.doorLink(ID, "unlock"))[0]);
        assertNull(Controls.readDoorLink(Controls.doorLink(ID, "turn-on")));
        assertNull(Controls.readDoorLink(Controls.doorLink("abc", "unlock")));
        assertNull(Controls.readDoorLink("polaris://open?device=" + ID + "&action=unlock"));
    }
}
