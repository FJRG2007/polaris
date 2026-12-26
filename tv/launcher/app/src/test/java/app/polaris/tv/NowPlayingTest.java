package app.polaris.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.util.Arrays;

public class NowPlayingTest {

    private static NowPlaying.Session playing(long positionMs) {
        NowPlaying.Session session = new NowPlaying.Session();
        session.app = "com.example.video";
        session.title = "A film";
        session.state = "playing";
        session.positionMs = positionMs;
        session.durationMs = 600_000;
        return session;
    }

    @Test
    public void aPositionThatMovedAsExpectedIsNotNews() {
        assertFalse(NowPlaying.changed(playing(1_000), 0, playing(11_000), 10_000));
        assertTrue(NowPlaying.changed(playing(1_000), 0, playing(120_000), 10_000));
    }

    @Test
    public void startingStoppingAndPausingAreNews() {
        NowPlaying.Session paused = playing(1_000);
        paused.state = "paused";
        assertTrue(NowPlaying.changed(playing(1_000), 0, paused, 100));
        assertTrue(NowPlaying.changed(null, 0, playing(0), 0));
        assertTrue(NowPlaying.changed(playing(0), 0, null, 0));
        assertFalse(NowPlaying.changed(null, 0, null, 0));
    }

    @Test
    public void theReportSaysNullForWhatTheAppDoesNotSay() throws Exception {
        NowPlaying.Session session = playing(-1);
        session.durationMs = -1;
        JSONObject out = new JSONObject(NowPlaying.body(session, null)).getJSONObject("session");
        assertTrue(out.isNull("positionMs"));
        assertTrue(out.isNull("durationMs"));
        assertTrue(out.isNull("artworkId"));
        assertFalse(out.has("artwork"));
        assertTrue(new JSONObject(NowPlaying.body(null, null)).isNull("session"));
    }

    @Test
    public void onlyKnownCommandsAreRead() {
        String reply = "{\"commands\":[{\"name\":\"seek\",\"app\":\"a\",\"positionMs\":5},"
                + "{\"name\":\"reboot\",\"app\":\"a\"},{\"name\":\"skip\",\"app\":\"a\",\"deltaMs\":-10000}]}";
        assertEquals(2, NowPlaying.commands(reply).size());
        assertEquals(-10_000, NowPlaying.commands(reply).get(1).ms);
        assertTrue(NowPlaying.commands("<html>").isEmpty());
        assertTrue(NowPlaying.known("{\"commands\":[]}"));
        assertFalse(NowPlaying.known("{\"known\":false}"));
    }

    @Test
    public void statesActionsAndSkips() {
        assertEquals("playing", NowPlaying.state(3));
        assertNull(NowPlaying.state(1));
        assertEquals(Arrays.asList("play", "pause", "seek"), NowPlaying.actions((1L << 9) | (1L << 8)));
        assertEquals(0, NowPlaying.skipTarget(3_000, -10_000, 60_000));
        assertEquals(60_000, NowPlaying.skipTarget(55_000, 10_000, 60_000));
    }
}
