package app.polaris.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** What a TV will open from an inbox answer. */
public class ShowInboxTest {

    private static final String ID = "0192f0c4-1111-7222-8333-444455556666";
    private static final String PATH = "/tv-show?lang=es-ES#eyJzaG93IjoieCJ9.c2lnbmF0dXJl";

    private static String answer(String id, String path) {
        return "{\"show\":{\"id\":\"" + id + "\",\"path\":\"" + path + "\"}}";
    }

    @Test
    public void readsAShow() {
        ShowInbox.Show show = ShowInbox.parse(answer(ID, PATH));
        assertEquals(ID, show.id);
        assertEquals(PATH, show.path);
    }

    @Test
    public void nothingWaiting() {
        assertNull(ShowInbox.parse("{\"show\":null}"));
        assertNull(ShowInbox.parse("{}"));
        assertNull(ShowInbox.parse("<html>"));
    }

    @Test
    public void opensOnlyTheShowPageOfThisInstance() {
        assertNull(ShowInbox.parse(answer(ID, "https://elsewhere.example/tv-show?lang=en-US#abcdefghijkl")));
        assertNull(ShowInbox.parse(answer(ID, "//elsewhere.example/tv-show?lang=en-US#abcdefghijkl")));
        assertNull(ShowInbox.parse(answer(ID, "@elsewhere.example/")));
        assertNull(ShowInbox.parse(answer(ID, "/account?lang=en-US#abcdefghijkl")));
        assertNull(ShowInbox.parse(answer("../etc", PATH)));
    }

    @Test
    public void backsOffWhileNothingAnswers() {
        assertEquals(2_000, ShowInbox.pause(200, 0));
        assertEquals(15_000, ShowInbox.pause(0, 1));
        assertEquals(30_000, ShowInbox.pause(502, 2));
        assertEquals(300_000, ShowInbox.pause(0, 40));
        assertEquals(300_000, ShowInbox.pause(404, 1));
    }

    @Test
    public void theSameShowIsOpenedOnce() {
        assertTrue(ShowInbox.repeated(ID, 1_000, ID, 500));
        assertFalse(ShowInbox.repeated(ID, 500 + ShowInbox.REPEAT_MS, ID, 500));
        assertFalse(ShowInbox.repeated(ID, 1_000, null, 0));
    }

    @Test
    public void opensByItselfOnlyWhereAndroidAllows() {
        assertTrue(ShowInbox.mayStart(28, false, false, false));
        assertTrue(ShowInbox.mayStart(34, true, false, false));
        assertTrue(ShowInbox.mayStart(34, false, true, false));
        assertTrue(ShowInbox.mayStart(34, false, false, true));
        assertFalse(ShowInbox.mayStart(34, false, false, false));
    }
}
