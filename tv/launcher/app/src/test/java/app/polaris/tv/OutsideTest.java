package app.polaris.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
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
        assertEquals("Winter lake 02", OwnPictures.label(OwnPictures.PREFIX + "winter-lake_02.jpg"));
    }

    @Test
    public void aPictureKeptIsOneTheScreensAccept() {
        int[][] photos = {{3648, 2736}, {7296, 5472}, {2736, 3648}, {3840, 2187}, {12000, 9000}, {20000, 400}};
        for (int[] photo : photos) {
            int sample = OwnPictures.sample(photo[0], photo[1]);
            assertTrue(WallpaperSize.accepted((photo[0] + sample - 1) / sample, (photo[1] + sample - 1) / sample));
        }
        assertEquals(1, OwnPictures.sample(3840, 2160));
        assertEquals(1, OwnPictures.sample(640, 480));
        assertEquals(2, OwnPictures.sample(3648, 2736));
    }

    @Test
    public void anOwnPictureNeverSharesAThemesName() {
        String kept = OwnPictures.free(new java.io.File("nowhere"), OwnPictures.safeName("wallpaper.jpg")).getName();
        assertEquals("own~wallpaper.jpg", kept);
        assertFalse(ThemeFiles.collectionImage(kept));
    }

    @Test
    public void snowKeepsFallingSmoothlyOnATvLeftOnForWeeks() {
        double month = 30 * 24 * 3600;
        for (int frame = 0; frame < 100; frame++) {
            float before = SeasonSceneView.fallen(0.2f, 0.05f, month + frame * 0.05);
            float after = SeasonSceneView.fallen(0.2f, 0.05f, month + (frame + 1) * 0.05);
            assertEquals(0.0025f, (after - before + 1) % 1, 0.0001f);
        }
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
