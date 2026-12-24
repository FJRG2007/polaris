package app.polaris.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowDialog;

/** Launcher settings with a remote: the groups on the left, their rows on the right, and what a row changes. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34, qualifiers = "en-rUS-w960dp-h540dp-land-television-xhdpi")
public class LauncherSettingsTest {

    private LauncherSettingsActivity screen;

    @Before
    public void open() {
        screen = Robolectric.buildActivity(LauncherSettingsActivity.class).setup().get();
        reachable(screen.getWindow().getDecorView());
    }

    /** Robolectric's window is always in touch mode, where a row only a remote reaches refuses the focus. */
    private static void reachable(View view) {
        if (view.isFocusable()) view.setFocusableInTouchMode(true);
        if (!(view instanceof ViewGroup)) return;
        ViewGroup group = (ViewGroup) view;
        for (int i = 0; i < group.getChildCount(); i++) reachable(group.getChildAt(i));
    }

    private void press(int key) {
        screen.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, key));
        screen.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, key));
    }

    private int focused() {
        return screen.getWindow().getCurrentFocus().getId();
    }

    @Test
    public void focusOnAGroupShowsItsRowsAlone() {
        screen.findViewById(R.id.navScreensaver).requestFocus();
        assertEquals(View.VISIBLE, screen.findViewById(R.id.sectionScreensaver).getVisibility());
        assertEquals(View.GONE, screen.findViewById(R.id.sectionHome).getVisibility());
    }

    @Test
    public void rightEntersAGroupAndLeftComesBackToIt() {
        screen.findViewById(R.id.navLook).requestFocus();
        press(KeyEvent.KEYCODE_DPAD_RIGHT);
        assertEquals(R.id.wallpaperChoice, focused());
        // A row far down is level with another group; Left still goes back to the one it is in.
        screen.findViewById(R.id.animationsChoice).requestFocus();
        press(KeyEvent.KEYCODE_DPAD_LEFT);
        assertEquals(R.id.navLook, focused());
    }

    @Test
    public void downPastTheLastRowStaysOnThePage() {
        int[][] ends = {{R.id.navScreensaver, R.id.saverTryChoice}, {R.id.navPeople, R.id.profilesChoice}};
        boolean groupIsNext = false;
        for (int[] end : ends) {
            screen.findViewById(end[0]).requestFocus();
            layOut();
            View row = screen.findViewById(end[1]);
            row.requestFocus();
            View next = row.focusSearch(View.FOCUS_DOWN);
            boolean group = next != null && next.getParent() == screen.findViewById(R.id.settingsNav);
            groupIsNext |= group;
            assertEquals(group, screen.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_DOWN)));
            assertEquals(end[1], focused());
        }
        assertTrue(groupIsNext);
        screen.findViewById(R.id.navHome).requestFocus();
        assertFalse(screen.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_DOWN)));
    }

    private void layOut() {
        View root = screen.getWindow().getDecorView();
        root.measure(View.MeasureSpec.makeMeasureSpec(1920, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(1080, View.MeasureSpec.EXACTLY));
        root.layout(0, 0, 1920, 1080);
    }

    @Test
    public void anOwnPictureIsRemovedWithTheChoicesOfIt() throws Exception {
        java.io.File folder = OwnPictures.folder(app.polaris.tv.Config.dir(screen));
        assertTrue(folder.isDirectory() || folder.mkdirs());
        java.io.File picture = new java.io.File(folder, OwnPictures.PREFIX + "lake.jpg");
        java.nio.file.Files.write(picture.toPath(), new byte[]{1});
        android.content.SharedPreferences kept = screen.getSharedPreferences(app.polaris.tv.Config.SETTINGS_NAME, 0);
        kept.edit().putString(app.polaris.tv.Config.WALLPAPER_CHOICE_KEY, picture.getName())
                .putString(ClockScene.PICTURE_KEY, ClockScene.BLACK).commit();
        screen.findViewById(R.id.wallpaperChoice).performClick();
        find(latestPanel(), screen.getString(R.string.picture_remove)).performClick();
        find(latestPanel(), "Lake").performClick();
        assertTrue(picture.exists());
        find(latestPanel(), screen.getString(R.string.picture_remove_confirm)).performClick();
        assertFalse(picture.exists());
        assertFalse(kept.contains(app.polaris.tv.Config.WALLPAPER_CHOICE_KEY));
        assertEquals(ClockScene.BLACK, kept.getString(ClockScene.PICTURE_KEY, null));
    }

    @Test
    public void aPhotoIsTurnedTheWayItWasHeld() {
        android.graphics.Bitmap wide = android.graphics.Bitmap.createBitmap(40, 20, android.graphics.Bitmap.Config.ARGB_8888);
        android.graphics.Bitmap tall = OwnPictures.upright(wide, android.media.ExifInterface.ORIENTATION_ROTATE_90);
        assertEquals(20, tall.getWidth());
        assertEquals(40, tall.getHeight());
        assertEquals(tall, OwnPictures.upright(tall, android.media.ExifInterface.ORIENTATION_NORMAL));
    }

    private static View latestPanel() {
        return ShadowDialog.getLatestDialog().getWindow().getDecorView();
    }

    @Test
    public void aClickWithoutFocusOpensTheGroupClicked() {
        screen.findViewById(R.id.navSystem).performClick();
        assertEquals(View.VISIBLE, screen.findViewById(R.id.sectionSystem).getVisibility());
    }

    @Test
    public void theSeasonalLookTurnsOffAndHomeIsToldToRebuild() {
        android.content.SharedPreferences kept = screen.getSharedPreferences(app.polaris.tv.Config.SETTINGS_NAME, 0);
        long before = kept.getLong(app.polaris.tv.Config.SETTINGS_REVISION_KEY, 0);
        screen.findViewById(R.id.seasonChoice).performClick();
        assertFalse(kept.getBoolean(Season.KEY, true));
        assertTrue(kept.getLong(app.polaris.tv.Config.SETTINGS_REVISION_KEY, 0) > before);
    }

    @Test
    public void theScreensaversWaitIsPickedFromAPanel() {
        screen.findViewById(R.id.idleChoice).performClick();
        View panel = ShadowDialog.getLatestDialog().getWindow().getDecorView();
        find(panel, "10 min").performClick();
        assertFalse(ShadowDialog.getLatestDialog().isShowing());
        assertEquals(10, app.polaris.tv.Config.load(screen).homeIdleClockMinutes);
    }

    private static View find(View view, String text) {
        if (view instanceof SettingRow && text.contentEquals(((SettingRow) view).getText())) return view;
        if (!(view instanceof ViewGroup)) return null;
        ViewGroup group = (ViewGroup) view;
        for (int i = 0; i < group.getChildCount(); i++) {
            View found = find(group.getChildAt(i), text);
            if (found != null) return found;
        }
        return null;
    }
}
