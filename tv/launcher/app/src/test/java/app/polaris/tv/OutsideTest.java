package app.polaris.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.util.Locale;

/** The weather line's reading and the names of the person's own pictures. */
public class OutsideTest {

    @Test
    public void readsWhatPolarisSends() throws Exception {
        Weather now = Weather.parse(new JSONObject(
                "{\"place\":\"Home\",\"group\":\"snow\",\"temperature\":-3.4,\"high\":1.2,\"low\":-6}"));
        assertEquals("snow", now.sky);
        assertEquals(-3.4, now.temperature, 0.001);
        assertEquals(-6, now.low, 0.001);
    }

    @Test
    public void refusesAReadingItCannotDraw() throws Exception {
        assertNull(Weather.parse(null));
        assertNull(Weather.parse(new JSONObject("{\"group\":\"rain\"}")));
        assertNull(Weather.parse(new JSONObject("{\"group\":\"meteors\",\"temperature\":3}")));
        assertTrue(Double.isNaN(Weather.parse(new JSONObject(
                "{\"group\":\"rain\",\"temperature\":3,\"high\":null,\"low\":null}")).high));
    }

    @Test
    public void degreesFollowTheTvsRegion() {
        assertEquals("21\u00B0", Weather.degrees(21.4, new Locale("es", "ES")));
        assertEquals("70\u00B0", Weather.degrees(21.1, Locale.US));
        assertEquals("0\u00B0", Weather.degrees(-0.2, new Locale("es", "ES")));
    }

    @Test
    public void picturesReadAsWords() {
        assertEquals("Winter lake 02", OwnPictures.label("winter-lake_02.jpg"));
        assertEquals("Foto", OwnPictures.label("foto"));
    }

    @Test
    public void aPictureNameNeverLeavesItsFolder() {
        assertEquals("hosts", OwnPictures.safeName("../../etc/hosts"));
        assertEquals("Mi-foto-de-Navidad", OwnPictures.safeName("Mi foto de Navidad.png"));
        assertEquals("picture", OwnPictures.safeName(null));
        assertEquals("picture", OwnPictures.safeName("***.jpg"));
        assertEquals(40, OwnPictures.safeName("a".repeat(200)).length());
    }
}
