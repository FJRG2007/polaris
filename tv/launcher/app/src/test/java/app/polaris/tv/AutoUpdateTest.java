package app.polaris.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class AutoUpdateTest {

    private static final long NOW = 1_800_000_000_000L;
    private static final long LONG_AGO = AutoUpdate.HOME_IDLE_MS;

    @Test
    public void aDarkScreenOrAScreensaverIsIdle() {
        assertTrue(AutoUpdate.idle(false, false, false, false, 0));
        assertTrue(AutoUpdate.idle(true, true, false, false, 0));
    }

    @Test
    public void soundPlayingIsNeverIdle() {
        assertFalse(AutoUpdate.idle(false, false, true, false, LONG_AGO));
        assertFalse(AutoUpdate.idle(true, true, true, true, LONG_AGO));
    }

    @Test
    public void homeIsIdleOnlyOnceLeftAlone() {
        assertFalse(AutoUpdate.idle(true, false, false, true, LONG_AGO - 1));
        assertTrue(AutoUpdate.idle(true, false, false, true, LONG_AGO));
    }

    @Test
    public void anotherAppInFrontIsNeverIdle() {
        assertFalse(AutoUpdate.idle(true, false, false, false, Long.MAX_VALUE));
    }

    @Test
    public void checksOnTheFirstRunAndEveryFewHours() {
        assertEquals(AutoUpdate.Step.CHECK, AutoUpdate.decide(NOW, 0, false, true, true));
        long recent = NOW - AutoUpdate.CHECK_EVERY_MS + 1;
        assertEquals(AutoUpdate.Step.NOTHING, AutoUpdate.decide(NOW, recent, false, true, true));
        assertEquals(AutoUpdate.Step.CHECK,
                AutoUpdate.decide(NOW, NOW - AutoUpdate.CHECK_EVERY_MS, false, true, false));
        assertEquals(AutoUpdate.Step.CHECK, AutoUpdate.decide(NOW, NOW + 1, false, true, false));
    }

    @Test
    public void installsOnlyWhenIdleAndAbleToWithoutAsking() {
        assertEquals(AutoUpdate.Step.INSTALL, AutoUpdate.decide(NOW, NOW, true, true, true));
        assertEquals(AutoUpdate.Step.NOTHING, AutoUpdate.decide(NOW, NOW, true, true, false));
        assertEquals(AutoUpdate.Step.NOTHING, AutoUpdate.decide(NOW, NOW, true, false, true));
    }

    @Test
    public void aFailedVersionWaitsADayButANewerOneDoesNot() {
        assertTrue(AutoUpdate.held("3.16", "3.16", NOW - 1, NOW));
        assertFalse(AutoUpdate.held("3.16", "3.16", NOW - AutoUpdate.HELD_MS, NOW));
        assertFalse(AutoUpdate.held("3.17", "3.16", NOW - 1, NOW));
        assertFalse(AutoUpdate.held("3.16", null, 0, NOW));
    }

    @Test
    public void theNoticeSaysWhatIsHappening() {
        assertEquals(AutoUpdate.Notice.NONE, AutoUpdate.notice(false, false, false));
        assertEquals(AutoUpdate.Notice.AVAILABLE, AutoUpdate.notice(false, true, true));
        assertEquals(AutoUpdate.Notice.INSTALL, AutoUpdate.notice(false, true, false));
        assertEquals(AutoUpdate.Notice.UPDATING, AutoUpdate.notice(true, true, true));
    }
}
