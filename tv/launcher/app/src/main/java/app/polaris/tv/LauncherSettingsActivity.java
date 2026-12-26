package app.polaris.tv;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.LinearLayout;
import android.widget.Toast;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/** Remote-friendly settings owned by the launcher; system settings stay one row away. */
public final class LauncherSettingsActivity extends Activity {
    @Override
    protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(LauncherLocale.wrap(base));   // locale
    }

    static final String EXTRA_REORDER = "app.polaris.tv.extra.REORDER_FROM_SETTINGS";
    /** From "Who's watching?": open straight on Add profile or on the profile list. */
    static final String EXTRA_PROFILES = "app.polaris.tv.extra.PROFILES";
    static final String PROFILES_ADD = "add";
    static final String PROFILES_MANAGE = "manage";
    private SettingRow profilesChoice;
    /** The colour names, in the order of Profiles.AVATARS. */
    private static final int[] AVATAR_NAMES = {R.string.profile_avatar_blue, R.string.profile_avatar_teal,
            R.string.profile_avatar_green, R.string.profile_avatar_lime, R.string.profile_avatar_amber,
            R.string.profile_avatar_orange, R.string.profile_avatar_red, R.string.profile_avatar_pink,
            R.string.profile_avatar_purple, R.string.profile_avatar_indigo, R.string.profile_avatar_slate,
            R.string.profile_avatar_brown};
    private SharedPreferences choices;
    private final TextView[] columnChoices = new TextView[4];
    private final TextView[] rowChoices = new TextView[4];
    private static final int[] DOCK_OPACITIES = {100, 70, 50, 30};
    private final TextView[] dockChoices = new TextView[DOCK_OPACITIES.length];
    private static final String[] CLOCK_FORMATS = {"system", "12", "24"};
    private final TextView[] clockChoices = new TextView[CLOCK_FORMATS.length];
    private SettingRow wallpaperChoice;
    private SettingRow animationsChoice;
    private SettingRow advancedChoice;
    private SettingRow followThemeChoice;
    private SettingRow openOnStartChoice;
    private SettingRow dnsChoice;
    private SettingRow updatesChoice;
    private SettingRow nowPlayingChoice;
    private SettingRow languageChoice;
    private SettingRow seasonChoice;
    private SettingRow weatherChoice;
    private SettingRow idleChoice;
    private SettingRow saverPictureChoice;
    private HomePreview preview;
    private static final int[] IDLE_MINUTES = {0, 2, 5, 10, 20, 30, 60};
    private static final int PICK_PICTURE = 7;
    /** Where the picture being picked goes: Config.WALLPAPER_CHOICE_KEY or ClockScene.PICTURE_KEY. */
    private String pictureFor;
    /** The groups on the left and the page each one shows, in the same order. */
    private static final int[] NAV = {R.id.navHome, R.id.navLook, R.id.navScreensaver, R.id.navPeople, R.id.navSystem};
    private static final int[] SECTIONS = {R.id.sectionHome, R.id.sectionLook, R.id.sectionScreensaver, R.id.sectionPeople,
            R.id.sectionSystem};
    private int section = -1;
    private static final String SECTION_STATE = "section", PICTURE_STATE = "pictureFor";
    private int columns;
    private int rowsBelowDock;
    private int dockOpacity;
    private String clockFormat;
    private boolean animations;
    private boolean advancedEffects;

    @Override
    protected void onResume() {
        super.onResume();
        ProfileSession.guardResumed(this);   // a profile's PIN is owed: back to "Who's watching?"
    }

    @Override
    protected void onPause() {
        super.onPause();
        ProfileSession.guardPaused(this);
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_launcher_settings);
        choices = getSharedPreferences(Config.SETTINGS_NAME, MODE_PRIVATE);
        Config config = Config.load(this);
        View reorderChoice = findViewById(R.id.reorderChoice);
        reorderChoice.setVisibility(config.launcherSettingsButton ? View.VISIBLE : View.GONE);
        pictureFor = state == null ? null : state.getString(PICTURE_STATE);
        for (int i = 0; i < NAV.length; i++) {
            final int at = i;
            View group = findViewById(NAV[i]);
            group.setOnFocusChangeListener((v, focused) -> {
                if (focused) showSection(at);
            });
            // A pointer (an air mouse, a phone remote) clicks without focusing first.
            group.setOnClickListener(v -> {
                showSection(at);
                enterSection();
            });
        }
        reorderChoice.setOnClickListener(v -> {
            setResult(RESULT_OK, new Intent().putExtra(EXTRA_REORDER, true));
            finish();
        });
        findViewById(R.id.polarisChoice).setOnClickListener(
                v -> startActivity(new Intent(this, PolarisActivity.class)));
        profilesChoice = findViewById(R.id.profilesChoice);
        profilesChoice.setOnClickListener(v -> openProfiles());
        refreshProfilesRow();
        String profilesAsk = getIntent().getStringExtra(EXTRA_PROFILES);
        if (state == null && PROFILES_ADD.equals(profilesAsk)) askProfileName(null);
        else if (state == null && PROFILES_MANAGE.equals(profilesAsk)) openProfiles();
        languageChoice = findViewById(R.id.languageChoice);
        languageChoice.setOnClickListener(v -> openLanguages());
        findViewById(R.id.tvSettingsChoice).setOnClickListener(v ->
                open(SystemSettings.intent(this, Settings.ACTION_SETTINGS)));
        dnsChoice = findViewById(R.id.dnsChoice);
        dnsChoice.setOnClickListener(v -> openDns());
        nowPlayingChoice = findViewById(R.id.nowPlayingChoice);
        nowPlayingChoice.setOnClickListener(v -> chooseNowPlaying());
        updatesChoice = findViewById(R.id.updatesChoice);
        updatesChoice.setOnClickListener(v -> openUpdates());
        SettingRow catalogChoice = findViewById(R.id.catalogChoice);
        catalogChoice.setText(getString(R.string.catalog_row));
        catalogChoice.name(getString(R.string.catalog_row), null);
        catalogChoice.setOnClickListener(v -> startActivity(new Intent(this, ThemesAddonsActivity.class)));
        preview = findViewById(R.id.homePreview);
        previewWallpaper(config);
        seasonChoice = findViewById(R.id.seasonChoice);
        seasonChoice.setOnClickListener(v -> {
            choices.edit().putBoolean(Season.KEY, !choices.getBoolean(Season.KEY, true)).apply();
            changed();
            refresh();
        });
        weatherChoice = findViewById(R.id.weatherChoice);
        weatherChoice.setOnClickListener(v -> {
            choices.edit().putBoolean(Weather.KEY, !choices.getBoolean(Weather.KEY, true)).apply();
            refresh();
        });
        idleChoice = findViewById(R.id.idleChoice);
        idleChoice.setOnClickListener(v -> openIdle());
        saverPictureChoice = findViewById(R.id.saverPictureChoice);
        saverPictureChoice.setOnClickListener(v -> openSaverPicture());
        findViewById(R.id.saverTryChoice).setOnClickListener(v -> startActivity(new Intent(this, ClockActivity.class)));
        SettingRow saverSystem = findViewById(R.id.saverSystemChoice);
        Intent dreams = new Intent(Settings.ACTION_DREAM_SETTINGS);
        if (dreams.resolveActivity(getPackageManager()) != null) {
            saverSystem.setVisibility(View.VISIBLE);
            saverSystem.name(getString(R.string.saver_system), getString(R.string.saver_system_note));
            saverSystem.setOnClickListener(v -> open(dreams));
        }
        columns = config.columns;
        rowsBelowDock = config.rowsBelowDock;
        dockOpacity = config.dockOpacity;
        clockFormat = config.clockFormat;
        animations = config.animations;
        advancedEffects = config.animations && config.advancedEffects;

        int[] ids = {R.id.columns4, R.id.columns5, R.id.columns6, R.id.columns7};
        for (int i = 0; i < ids.length; i++) {
            final int value = i + 4;
            columnChoices[i] = findViewById(ids[i]);
            columnChoices[i].setOnClickListener(v -> {
                if (columns == value) return;
                columns = value;
                choices.edit().putInt("columns", value).apply();
                changed();
                refresh();
            });
        }
        int[] rowIds = {R.id.rows0, R.id.rows1, R.id.rows2, R.id.rows3};
        for (int i = 0; i < rowIds.length; i++) {
            final int value = i;
            rowChoices[i] = findViewById(rowIds[i]);
            rowChoices[i].setOnClickListener(v -> {
                if (rowsBelowDock == value) return;
                rowsBelowDock = value;
                choices.edit().putInt(Config.ROWS_BELOW_DOCK_KEY, value).apply();
                changed();
                refresh();
            });
        }
        int[] dockIds = {R.id.dock100, R.id.dock70, R.id.dock50, R.id.dock30};
        for (int i = 0; i < dockIds.length; i++) {
            final int value = DOCK_OPACITIES[i];
            dockChoices[i] = findViewById(dockIds[i]);
            dockChoices[i].setOnClickListener(v -> {
                if (dockOpacity == value) return;
                dockOpacity = value;
                choices.edit().putInt(Config.DOCK_OPACITY_KEY, value).apply();
                changed();
                refresh();
            });
        }
        int[] clockIds = {R.id.clockSystem, R.id.clock12, R.id.clock24};
        for (int i = 0; i < clockIds.length; i++) {
            final String value = CLOCK_FORMATS[i];
            clockChoices[i] = findViewById(clockIds[i]);
            clockChoices[i].setOnClickListener(v -> {
                if (value.equals(clockFormat)) return;
                clockFormat = value;
                choices.edit().putString(Config.CLOCK_FORMAT_KEY, value).apply();
                changed();
                refresh();
            });
        }
        // Mirror text alignment without globally opting the launcher into RTL. Numeric rows
        // still need explicit ordering in Android's no-supportsRtl compatibility mode.
        if (getResources().getBoolean(R.bool.rtl_menu_bar))
            findViewById(android.R.id.content).setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        if (getResources().getBoolean(R.bool.rtl_app_grid)) {
            reverseRow(columnChoices);
            reverseRow(rowChoices);
            reverseRow(dockChoices);
            reverseRow(clockChoices);
        }
        wallpaperChoice = findViewById(R.id.wallpaperChoice);
        wallpaperChoice.setOnClickListener(v -> showWallpaperPicker());
        animationsChoice = findViewById(R.id.animationsChoice);
        animationsChoice.setOnClickListener(v -> {
            animations = !animations;
            if (!animations) advancedEffects = false;
            choices.edit().putBoolean("animations", animations)
                    .putBoolean("advanced_effects", advancedEffects).apply();
            changed();
            refresh();
        });
        advancedChoice = findViewById(R.id.advancedChoice);
        advancedChoice.setOnClickListener(v -> {
            if (advancedEffects) {
                setAdvanced(false);
            } else {
                new Panel(this)
                        .setTitle(R.string.advanced_effects)
                        .setMessage(R.string.advanced_effects_warning)
                        .setPositiveButton(R.string.enable, (dialog, which) -> setAdvanced(true))
                        .setNegativeButton(android.R.string.cancel, null)
                        .show();
            }
        });
        openOnStartChoice = findViewById(R.id.openOnStartChoice);
        if (config.openOnStartChoice) {
            openOnStartChoice.setVisibility(View.VISIBLE);
            openOnStartChoice.setOnClickListener(v -> showOpenOnStartPicker());
        }
        followThemeChoice = findViewById(R.id.followThemeChoice);
        followThemeChoice.setOnClickListener(v -> {
            if (!hasOnTvChoices()) return;
            SharedPreferences.Editor clear = choices.edit();
            for (String key : ON_TV_CHOICES) clear.remove(key);
            clear.commit();
            Config current = Config.load(this);
            columns = current.columns;
            rowsBelowDock = current.rowsBelowDock;
            dockOpacity = current.dockOpacity;
            clockFormat = current.clockFormat;
            animations = current.animations;
            advancedEffects = current.animations && current.advancedEffects;
            previewWallpaper(current);
            changed();
            refresh();
        });
        findViewById(R.id.defaultHomeChoice).setOnClickListener(v ->
                open(new Intent(this, HomeSettingsActivity.class)));
        refresh();
        for (int id : new int[]{R.id.polarisChoice, R.id.tvSettingsChoice, R.id.defaultHomeChoice, R.id.reorderChoice,
                R.id.saverTryChoice, R.id.catalogChoice}) {
            ((SettingRow) findViewById(id)).value(null);
        }
        int open = state == null ? profilesAsk == null ? 0 : 3 : state.getInt(SECTION_STATE);
        showSection(open);
        findViewById(NAV[open]).requestFocus();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putInt(SECTION_STATE, section);
        out.putString(PICTURE_STATE, pictureFor);
    }

    /** Shows one group's rows and marks it on the left. */
    private void showSection(int at) {
        if (section == at) return;
        section = at;
        for (int i = 0; i < NAV.length; i++) {
            findViewById(NAV[i]).setSelected(i == at);
            findViewById(SECTIONS[i]).setVisibility(i == at ? View.VISIBLE : View.GONE);
        }
    }

    private boolean enterSection() {
        ViewGroup page = findViewById(SECTIONS[section]);
        page.scrollTo(0, 0);
        View first = firstRow(page);
        return first != null && first.requestFocus();
    }

    /** The row a page opens on: the first one, or the choice in force when the page starts with a line of them. */
    private static View firstRow(ViewGroup page) {
        for (View view : page.getFocusables(View.FOCUS_DOWN)) {
            if (view == page) continue;
            if (view instanceof SettingRow || view.isSelected()) return view;
        }
        return null;
    }

    /**
     * Between the two sides: into the open group, and back to it - never to whichever group is level with the row.
     * Up and Down stay on their side: past a page's last row the nearest focusable is a group, which would open.
     */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (event.getAction() == KeyEvent.ACTION_DOWN
                && (code == KeyEvent.KEYCODE_DPAD_LEFT || code == KeyEvent.KEYCODE_DPAD_RIGHT)) {
            boolean rtl = getResources().getBoolean(R.bool.rtl_menu_bar);
            boolean inwards = (code == KeyEvent.KEYCODE_DPAD_RIGHT) != rtl;
            View focus = getWindow().getCurrentFocus();
            ViewGroup nav = findViewById(R.id.settingsNav);
            if (focus != null && focus.getParent() == nav) {
                if (inwards) return enterSection();
            } else if (focus != null && !inwards) {
                View next = focus.focusSearch(rtl ? View.FOCUS_RIGHT : View.FOCUS_LEFT);
                if (next == null || next == focus || next.getParent() == nav) return findViewById(NAV[section]).requestFocus();
            }
        }
        if (super.dispatchKeyEvent(event)) return true;
        return event.getAction() == KeyEvent.ACTION_DOWN
                && (code == KeyEvent.KEYCODE_DPAD_UP || code == KeyEvent.KEYCODE_DPAD_DOWN)
                && leavesPage(code == KeyEvent.KEYCODE_DPAD_UP ? View.FOCUS_UP : View.FOCUS_DOWN);
    }

    private boolean leavesPage(int direction) {
        View focus = getWindow().getCurrentFocus();
        ViewGroup nav = findViewById(R.id.settingsNav);
        if (focus == null || focus.getParent() == nav) return false;
        View next = focus.focusSearch(direction);
        return next != null && next.getParent() == nav;
    }

    /** A string like "Animations: %1$s" as the row's name alone: the value has its own place at the row's end. */
    private String label(int res) {
        return getString(res, "").replaceAll("[\\s:\uFF1A\u00A0]+$", "");
    }

    /** The picture Home shows, small, behind the preview. Read off the main thread. */
    private void previewWallpaper(Config config) {
        File shown = config.wallpapers.isEmpty() ? null : config.wallpapers.get(0);
        if (shown == null) {
            preview.wallpaper(null);
            return;
        }
        new Thread(() -> {
            Bitmap small = OwnPictures.small(shown, 640);
            runOnUiThread(() -> preview.wallpaper(small));
        }, "settings-preview").start();
    }

    private void openIdle() {
        int now = Config.load(this).homeIdleClockMinutes;
        String[] names = new String[IDLE_MINUTES.length];
        int checked = -1;
        for (int i = 0; i < names.length; i++) {
            names[i] = idleLabel(IDLE_MINUTES[i]);
            if (IDLE_MINUTES[i] == now) checked = i;
        }
        new Panel(this)
                .setTitle(R.string.saver_after)
                .setMessage(R.string.saver_after_note)
                .setSingleChoiceItems(names, checked, (dialog, which) -> {
                    dialog.dismiss();
                    choices.edit().putInt(Config.IDLE_MINUTES_KEY, IDLE_MINUTES[which]).apply();
                    changed();
                    refresh();
                })
                .show();
    }

    private String idleLabel(int minutes) {
        return minutes == 0 ? getString(R.string.saver_never) : getString(R.string.saver_minutes, minutes);
    }

    /** What stands behind the screensaver's clock: Home's picture, the glow, black, or one picture. */
    private void openSaverPicture() {
        List<File> images = OwnPictures.all(Config.dir(this));
        String[] fixed = {ClockScene.HOME, ClockScene.GLOW, ClockScene.BLACK};
        String[] names = new String[fixed.length + images.size()];
        names[0] = getString(R.string.saver_picture_home);
        names[1] = getString(R.string.saver_picture_glow);
        names[2] = getString(R.string.saver_picture_black);
        String now = saverPicture();
        int checked = -1;
        for (int i = 0; i < names.length; i++) {
            if (i >= fixed.length) names[i] = OwnPictures.label(images.get(i - fixed.length).getName());
            if (now.equals(i < fixed.length ? fixed[i] : images.get(i - fixed.length).getName())) checked = i;
        }
        Panel panel = new Panel(this)
                .setTitle(R.string.saver_picture)
                .setSingleChoiceItems(names, checked, (dialog, which) -> {
                    dialog.dismiss();
                    choices.edit().putString(ClockScene.PICTURE_KEY,
                            which < fixed.length ? fixed[which] : images.get(which - fixed.length).getName()).apply();
                    refresh();
                });
        for (int i = 0; i < images.size(); i++) panel.picture(fixed.length + i, images.get(i));
        offerOwnPicture(panel, ClockScene.PICTURE_KEY).show();
    }

    /** The background in force, the theme's own when nothing was picked. */
    private String saverPicture() {
        String pick = choices.getString(ClockScene.PICTURE_KEY, "");
        if (!pick.isEmpty()) return pick;
        Config config = Config.load(this);
        return config.clockWallpaper ? ClockScene.HOME : config.clockGlow ? ClockScene.GLOW : ClockScene.BLACK;
    }

    private String saverPictureLabel() {
        String pick = saverPicture();
        switch (pick) {
            case ClockScene.HOME: return getString(R.string.saver_picture_home);
            case ClockScene.GLOW: return getString(R.string.saver_picture_glow);
            case ClockScene.BLACK: return getString(R.string.saver_picture_black);
            default: return OwnPictures.label(pick);
        }
    }

    /** Adds the way to a picture of one's own, on a TV that has something to pick it with, and to take one out. */
    private Panel offerOwnPicture(Panel panel, String key) {
        File dir = Config.dir(this);
        if (!OwnPictures.own(dir).isEmpty()) {
            panel.setNegativeButton(R.string.picture_remove, (dialog, which) -> openRemovePicture());
        }
        Intent chooser = OwnPictures.chooser(this);
        if (chooser == null) return panel;
        return panel.setPositiveButton(R.string.picture_add, (dialog, which) -> {
            if (OwnPictures.full(dir)) {
                say(getString(R.string.picture_full, WallpaperRotation.MOST));
                return;
            }
            pictureFor = key;
            try {
                startActivityForResult(chooser, PICK_PICTURE);
            } catch (ActivityNotFoundException | SecurityException e) {
                Toast.makeText(this, R.string.not_available, Toast.LENGTH_LONG).show();
            }
        });
    }

    private void openRemovePicture() {
        List<File> own = OwnPictures.own(Config.dir(this));
        String[] names = new String[own.size()];
        for (int i = 0; i < names.length; i++) names[i] = OwnPictures.label(own.get(i).getName());
        Panel panel = new Panel(this)
                .setTitle(R.string.picture_remove)
                .setItems(names, (dialog, which) -> confirmRemovePicture(own.get(which)))
                .setNegativeButton(android.R.string.cancel, null);
        for (int i = 0; i < names.length; i++) panel.picture(i, own.get(i));
        panel.show();
    }

    private void confirmRemovePicture(File picture) {
        new Panel(this)
                .setTitle(OwnPictures.label(picture.getName()))
                .setMessage(R.string.picture_remove_note)
                .setPositiveButton(R.string.picture_remove_confirm, (dialog, which) -> removePicture(picture))
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    /** Takes the picture off the TV, and off Home and the screensaver where it was the one chosen. */
    private void removePicture(File picture) {
        if (!picture.delete() && picture.exists()) {
            say(getString(R.string.picture_remove_failed));
            return;
        }
        SharedPreferences.Editor edit = choices.edit();
        for (String key : new String[]{Config.WALLPAPER_CHOICE_KEY, ClockScene.PICTURE_KEY}) {
            if (picture.getName().equals(choices.getString(key, null))) edit.remove(key);
        }
        edit.apply();
        changed();
        Toast.makeText(this, R.string.picture_removed, Toast.LENGTH_SHORT).show();
        previewWallpaper(Config.load(this));
        refresh();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_PICTURE || result != RESULT_OK || data == null || data.getData() == null || pictureFor == null) return;
        String key = pictureFor;
        android.net.Uri picked = data.getData();
        File dir = Config.dir(this);
        new Thread(() -> {
            File added = null;
            try {
                added = OwnPictures.add(getApplicationContext(), dir, picked);
            } catch (IOException unreadable) {
                // Said below: the person picked it, so they hear that it did not work.
            }
            File kept = added;
            runOnUiThread(() -> {
                if (kept == null) {
                    if (!isFinishing() && !isDestroyed()) say(getString(R.string.picture_failed));
                    return;
                }
                choices.edit().putString(key, kept.getName()).apply();
                changed();
                Toast.makeText(this, R.string.picture_added, Toast.LENGTH_SHORT).show();
                previewWallpaper(Config.load(this));
                refresh();
            });
        }, "own-picture").start();
    }

    /** On: offers to turn it off. Off: asks for the hostname, filled in from the Polaris when it has one. */
    private void openDns() {
        PrivateDns dns = PrivateDnsSwitch.of(this);
        if (!dns.available()) {
            say(getString(R.string.dns_unavailable));
            return;
        }
        String ours = dns.ours();
        if (ours != null) {
            new Panel(this)
                    .setTitle(label(R.string.dns_row))
                    .setMessage(R.string.dns_intro)
                    .setPositiveButton(R.string.dns_turn_off, (dialog, which) -> runDns(null))
                    .setNegativeButton(android.R.string.cancel, null)
                    .show();
            return;
        }
        EditText field = new EditText(this);
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setHint(R.string.dns_hostname_hint);
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        String intro = getString(R.string.dns_intro) + "\n\n" + getString(R.string.dns_type_hostname);
        Panel ask = new Panel(this)
                .setTitle(label(R.string.dns_row))
                .setMessage(intro)
                .setView(field)
                .setPositiveButton(R.string.dns_turn_on, (dialog, which) -> runDns(field.getText().toString()))
                .setNegativeButton(android.R.string.cancel, null)
                .show();
        // The Polaris's own filter, when it publishes one, fills the field unless something was typed first.
        new Thread(() -> {
            String found = null;
            try {
                PolarisLink link = PolarisLink.loadDevice(this);
                if (link != null) found = link.networkFilterHostname();
            } catch (IOException unreachable) {
                // No filter to offer: the person types a resolver of their own.
            }
            String host = found;
            runOnUiThread(() -> {
                if (host == null || !ask.isShowing() || field.length() > 0) return;
                field.setText(host);
                ask.setMessage(getString(R.string.dns_intro) + "\n\n" + getString(R.string.dns_from_polaris));
            });
        }).start();
    }

    /** Turns it on with {@code typed}, or off when null, and says what happened. */
    private void runDns(String typed) {
        String host = typed == null ? null : PrivateDns.normalize(typed);
        Panel waiting = host == null ? null : new Panel(this)
                .setMessage(getString(R.string.dns_checking, host))
                .setCancelable(false)
                .show();
        new Thread(() -> {
            PrivateDns.Result result = typed == null ? PrivateDnsSwitch.turnOff(this)
                    : PrivateDnsSwitch.turnOn(this, typed);
            runOnUiThread(() -> {
                if (waiting != null) waiting.dismiss();
                if (isFinishing() || isDestroyed()) return;
                refresh();
                say(dnsMessage(result, host));
            });
        }).start();
    }

    private String dnsMessage(PrivateDns.Result result, String host) {
        switch (result) {
            case ON: return getString(R.string.dns_on, host);
            case REVERTED: return getString(R.string.dns_reverted, host);
            case BAD_HOSTNAME: return getString(R.string.dns_bad_hostname);
            case NO_PERMISSION: return getString(R.string.dns_no_permission);
            case UNAVAILABLE: return getString(R.string.dns_unavailable);
            case LEFT_AS_SET: return getString(R.string.dns_left_as_set);
            default: return getString(R.string.dns_off);
        }
    }

    private void say(String message) {
        new Panel(this).setMessage(message).setPositiveButton(android.R.string.ok, null).show();
    }

    private void reverseRow(TextView[] views) {
        LinearLayout row = (LinearLayout) views[0].getParent();
        row.removeAllViews();
        for (int i = views.length - 1; i >= 0; i--) row.addView(views[i]);
    }

    private void showWallpaperPicker() {
        File dir = Config.dir(this);
        List<File> images = OwnPictures.all(dir);
        // A theme with a single wallpaper.jpg offers that picture too (Config maps the choice back to it).
        File single = dir == null ? null : new File(dir, Config.WALLPAPER_NAME);
        if (single != null && single.isFile()) images.add(0, single);
        String[] labels = new String[images.size() + 1];
        for (int i = 0; i < images.size(); i++) labels[i] = OwnPictures.label(images.get(i).getName());
        labels[images.size()] = getString(R.string.wallpaper_none);
        String current = choices.getString(Config.WALLPAPER_CHOICE_KEY, null);
        int checked = "none".equals(current) ? images.size()
                : indexOf(images, current);
        Panel panel = new Panel(this)
                .setTitle(R.string.wallpaper_label)
                .setSingleChoiceItems(labels, checked, (dialog, which) -> {
                    dialog.dismiss();
                    if (which == images.size()) {
                        choices.edit().putString(Config.WALLPAPER_CHOICE_KEY, "none").apply();
                    } else {
                        choices.edit().putString(Config.WALLPAPER_CHOICE_KEY,
                                images.get(which).getName()).apply();
                    }
                    changed();
                    Toast.makeText(this, R.string.wallpaper_applied, Toast.LENGTH_SHORT).show();
                    previewWallpaper(Config.load(this));
                    refresh();
                })
                .setNeutralButton(R.string.wallpaper_theme_default, (dialog, which) -> {
                    choices.edit().remove(Config.WALLPAPER_CHOICE_KEY).apply();
                    changed();
                    previewWallpaper(Config.load(this));
                    refresh();
                });
        for (int i = 0; i < images.size(); i++) panel.picture(i, images.get(i));
        offerOwnPicture(panel, Config.WALLPAPER_CHOICE_KEY).show();
    }

    /** Off, then every app with a TV entry point by name. Saved at once; it is read on the next boot. */
    private void showOpenOnStartPicker() {
        PackageManager pm = getPackageManager();
        List<String[]> apps = new ArrayList<>();
        Intent tv = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER);
        for (ResolveInfo r : pm.queryIntentActivities(tv, 0)) {
            String pkg = r.activityInfo.packageName;
            if (pkg.equals(getPackageName())) continue;
            boolean seen = false;
            for (String[] a : apps) seen |= a[1].equals(pkg);
            if (!seen) apps.add(new String[]{r.loadLabel(pm).toString(), pkg});
        }
        Collections.sort(apps, (a, b) -> a[0].compareToIgnoreCase(b[0]));
        String[] labels = new String[apps.size() + 1];
        labels[0] = getString(R.string.off);
        String current = choices.getString(OpenOnStart.KEY, "");
        int checked = 0;
        for (int i = 0; i < apps.size(); i++) {
            labels[i + 1] = apps.get(i)[0];
            if (apps.get(i)[1].equals(current)) checked = i + 1;
        }
        new Panel(this)
                .setTitle(R.string.open_on_start_label)
                .setSingleChoiceItems(labels, checked, (dialog, which) -> {
                    dialog.dismiss();
                    if (which == 0) choices.edit().remove(OpenOnStart.KEY).apply();
                    else {
                        OpenOnStart.skipThisBoot(this);
                        choices.edit().putString(OpenOnStart.KEY, apps.get(which - 1)[1]).apply();
                    }
                    refresh();
                })
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    /** The picked app's name, its package when it is gone, or Off. */
    private String openOnStartLabel() {
        String pkg = choices.getString(OpenOnStart.KEY, "");
        if (pkg.isEmpty()) return getString(R.string.off);
        try {
            PackageManager pm = getPackageManager();
            return pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
        } catch (PackageManager.NameNotFoundException e) {
            return pkg;
        }
    }

    private static int indexOf(List<File> images, String name) {
        if (name == null) return -1;
        for (int i = 0; i < images.size(); i++) {
            if (images.get(i).getName().equals(name)) return i;
        }
        return -1;
    }

    /**
     * A choice was saved. Home rebuilds when it next resumes because the change count moved, whether these
     * settings are left with Back or with the remote's Home button (which cancels the activity result).
     */
    private void changed() {
        setResult(RESULT_OK);
        choices.edit().putLong(Config.SETTINGS_REVISION_KEY,
                choices.getLong(Config.SETTINGS_REVISION_KEY, 0) + 1).apply();
    }

    private void setAdvanced(boolean enabled) {
        advancedEffects = enabled;
        choices.edit().putBoolean("advanced_effects", enabled).apply();
        changed();
        refresh();
    }

    private void refresh() {
        for (int i = 0; i < columnChoices.length; i++) {
            columnChoices[i].setSelected(columns == i + 4);
        }
        for (int i = 0; i < rowChoices.length; i++) {
            rowChoices[i].setSelected(rowsBelowDock == i);
        }
        for (int i = 0; i < dockChoices.length; i++) {
            dockChoices[i].setSelected(dockOpacity == DOCK_OPACITIES[i]);
        }
        for (int i = 0; i < clockChoices.length; i++) {
            clockChoices[i].setSelected(CLOCK_FORMATS[i].equals(clockFormat));
        }
        String clock = android.text.format.DateFormat.format("12".equals(clockFormat)
                || "system".equals(clockFormat) && !android.text.format.DateFormat.is24HourFormat(this) ? "h:mm" : "HH:mm",
                new java.util.Date()).toString();
        preview.show(columns, rowsBelowDock, dockOpacity, clock);
        animationsChoice.name(label(R.string.animations_state), null);
        animationsChoice.on(animations);
        advancedChoice.name(label(R.string.advanced_effects_state), getString(R.string.advanced_effects_warning));
        advancedChoice.on(advancedEffects);
        advancedChoice.setEnabled(animations);
        advancedChoice.setAlpha(animations ? 1f : 0.5f);
        String wallpaperCurrent = choices.getString(Config.WALLPAPER_CHOICE_KEY, null);
        wallpaperChoice.name(label(R.string.wallpaper_state), null);
        wallpaperChoice.value("none".equals(wallpaperCurrent) ? getString(R.string.wallpaper_none)
                : wallpaperCurrent != null ? OwnPictures.label(wallpaperCurrent)
                : getString(R.string.wallpaper_theme_default));
        seasonChoice.name(getString(R.string.season_row), getString(R.string.season_note));
        seasonChoice.on(choices.getBoolean(Season.KEY, true));
        weatherChoice.name(getString(R.string.weather_row), getString(R.string.weather_note));
        weatherChoice.on(choices.getBoolean(Weather.KEY, true));
        idleChoice.name(getString(R.string.saver_after), getString(R.string.saver_after_note));
        idleChoice.value(idleLabel(Config.load(this).homeIdleClockMinutes));
        saverPictureChoice.value(saverPictureLabel());
        openOnStartChoice.name(label(R.string.open_on_start_state), null);
        openOnStartChoice.value(openOnStartLabel());
        followThemeChoice.name(getString(R.string.follow_theme), getString(R.string.follow_theme_hint));
        followThemeChoice.setEnabled(hasOnTvChoices());
        followThemeChoice.setAlpha(hasOnTvChoices() ? 1f : 0.5f);
        languageChoice.name(label(R.string.language_row), null);
        languageChoice.value(followsAccount()
                ? accountLanguageLabel() : languageLabel(Config.load(this).locale));
        refreshNowPlayingRow();
        String dnsHost = PrivateDnsSwitch.of(this).ours();
        dnsChoice.name(label(R.string.dns_row), dnsHost);
        dnsChoice.on(dnsHost != null);
        String newest = SelfUpdateRun.newest(this);
        updatesChoice.name(label(R.string.update_row), null);
        updatesChoice.value(newest != null && SelfUpdate.compare(newest, BuildConfig.VERSION_NAME) > 0
                ? BuildConfig.VERSION_NAME + " -> " + newest : BuildConfig.VERSION_NAME);
    }

    /** Only on a TV with a Polaris to tell. Says when Android's access is still missing. */
    private void refreshNowPlayingRow() {
        boolean linked = PolarisLink.connected(this);
        nowPlayingChoice.setVisibility(linked ? View.VISIBLE : View.GONE);
        if (!linked) return;
        boolean granted = NowPlayingRun.granted(this);
        nowPlayingChoice.name(label(R.string.now_playing_row),
                getString(granted ? R.string.now_playing_about : R.string.now_playing_needs_access));
        nowPlayingChoice.on(granted && NowPlayingRun.enabled(this));
    }

    /** Switches it off or on; without the access, opens Android's screen that grants it. */
    private void chooseNowPlaying() {
        if (NowPlayingRun.granted(this)) {
            NowPlayingRun.setEnabled(this, !NowPlayingRun.enabled(this));
            refreshNowPlayingRow();
            return;
        }
        Intent screen = new Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS");
        if (screen.resolveActivity(getPackageManager()) != null) open(screen);
        else say(getString(R.string.now_playing_no_screen));
    }

    /** Installed and newest, with Update now once the newest is known to be newer. */
    private void openUpdates() {
        if (!PolarisLink.anyConnected(this)) {
            say(getString(R.string.update_not_connected, BuildConfig.VERSION_NAME));
            return;
        }
        Panel shown = new Panel(this)
                .setTitle(R.string.update_title)
                .setMessage(updatesText(getString(R.string.update_checking)))
                .setPositiveButton(R.string.update_now, null)
                .setNegativeButton(android.R.string.cancel, null)
                .show();
        TextView now = shown.getButton(android.content.DialogInterface.BUTTON_POSITIVE);
        now.setEnabled(false);
        SelfUpdateRun.check(this, result -> {
            if (isFinishing() || isDestroyed() || !shown.isShowing()) return;
            refresh();
            shown.setMessage(updatesText(checkMessage(result)));
            if (result.outcome != SelfUpdate.Outcome.AVAILABLE) return;
            now.setEnabled(true);
            now.requestFocus();
            now.setOnClickListener(v -> {
                now.setEnabled(false);
                shown.setMessage(updatesText(getString(R.string.update_downloading, result.release.versionName)));
                if (!SelfUpdateRun.start(this, null, done -> {
                    if (isFinishing() || isDestroyed() || !shown.isShowing()) return;
                    shown.setMessage(updatesText(runMessage(done)));
                })) {
                    shown.setMessage(updatesText(getString(R.string.update_busy)));
                }
            });
        });
    }

    private String updatesText(String status) {
        return getString(R.string.update_installed, BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE) + "\n\n" + status;
    }

    private String checkMessage(SelfUpdate.Result result) {
        switch (result.outcome) {
            case AVAILABLE: return getString(R.string.update_available, result.release.versionName);
            case UP_TO_DATE: return getString(R.string.update_up_to_date, result.release.versionName);
            default: return runMessage(result);
        }
    }

    private String runMessage(SelfUpdate.Result result) {
        switch (result.outcome) {
            case NO_RELEASE: return getString(R.string.update_no_release);
            case UP_TO_DATE: return getString(R.string.update_up_to_date, result.release.versionName);
            case RATE_LIMITED: return getString(R.string.update_rate_limited);
            case MISMATCH: return getString(R.string.update_mismatch);
            case REFUSED: return getString(R.string.update_refused);
            case FAILED: return getString(R.string.update_failed, SelfUpdateRun.why(this, result.failure));
            case INSTALLING: return getString(R.string.update_installing);
            default: return getString(R.string.polaris_unreachable);
        }
    }

    /** The languages the launcher is translated into, as tags; "" first for the TV's own. */
    static final String[] LANGUAGES = {"", "en", "es", "es-419", "ca", "ast", "pt", "pt-PT", "fr", "it", "de",
            "nl", "da", "sv", "nb", "fi", "pl", "cs", "sk", "hu", "el", "uk", "ru", "sr-Latn", "tr", "ar", "he", "bn", "th", "vi",
            "id", "uz", "ja", "ko", "zh-CN", "zh-TW"};

    /** A language as its own speakers write it ("Español"), or "Same as the TV" for "". */
    private String languageLabel(String tag) {
        Locale locale = LauncherLocale.parse(tag);
        if (locale == null) return getString(R.string.language_tv);
        String name = locale.getDisplayName(locale);
        return name.isEmpty() ? tag : name.substring(0, 1).toUpperCase(locale) + name.substring(1);
    }

    /** Linked, with no language picked here: the launcher speaks the account's (LauncherLocale#resolve). */
    private boolean followsAccount() {
        return LauncherLocale.parse(choices.getString(Config.LANGUAGE_KEY, null)) == null
                && LauncherLocale.parse(PolarisLink.accountLocale(this)) != null;
    }

    private String accountLanguageLabel() {
        return getString(R.string.language_account, languageLabel(PolarisLink.accountLocale(this)));
    }

    private void refreshProfilesRow() {
        int count = Profiles.load(this).size();
        profilesChoice.name(getString(R.string.profiles_row), null);
        profilesChoice.value(count < 2 ? null : String.valueOf(count));
    }

    /** The profiles on this TV, then Add profile while there is room. */
    private void openProfiles() {
        List<Profiles.Profile> roster = Profiles.load(this);
        String linked = PolarisLink.connected(this, TvAccounts.SHARED) ? Profiles.linkedId(this) : null;
        List<String> names = new ArrayList<>();
        for (Profiles.Profile p : roster) {
            String name = ProfilePicker.displayName(this, p);
            if (p.kids) name = name + " - " + getString(R.string.kids_badge);
            TvAccounts.Mode mode = TvAccounts.mode(this, p);
            if (mode == TvAccounts.Mode.OWN) name = name + " - " + getString(R.string.account_own);
            else if (mode == TvAccounts.Mode.SHARED && p.id.equals(linked)) {
                name = name + " - " + getString(R.string.profile_linked_note);
            }
            names.add(name);
        }
        boolean room = Profiles.canAdd(roster);
        if (room) names.add(getString(R.string.profile_add));
        new Panel(this)
                .setTitle(R.string.profile_manage)
                .setItems(names.toArray(new String[0]), (dialog, which) -> {
                    if (which < roster.size()) openProfile(roster.get(which));
                    else askProfileName(null);
                })
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    /** Rename, colour, move and delete for one profile. */
    private void openProfile(Profiles.Profile profile) {
        List<Profiles.Profile> roster = Profiles.load(this);
        int at = Profiles.indexOf(roster, profile.id);
        if (at < 0) return;
        List<String> labels = new ArrayList<>();
        List<Runnable> actions = new ArrayList<>();
        labels.add(getString(R.string.profile_rename));
        actions.add(() -> unlock(profile, () -> askProfileName(profile)));
        labels.add(getString(R.string.account_row, getString(accountLabel(TvAccounts.mode(this, profile)))));
        actions.add(() -> unlock(profile, () -> openAccount(profile)));
        labels.add(getString(R.string.profile_change_avatar));
        actions.add(() -> unlock(profile, () -> pickAvatar(profile, null)));
        // A kids profile: its apps, and back to a standard profile, each behind a parent PIN.
        if (profile.kids) {
            labels.add(getString(R.string.kids_apps_row, profile.apps.size()));
            actions.add(() -> PinPad.checkParent(this, () -> pickKidsApps(profile.id)));
            labels.add(getString(R.string.kids_make_standard));
            actions.add(() -> PinPad.checkParent(this, () -> {
                Profiles.Profile now = Profiles.active(Profiles.load(this), profile.id);
                if (now != null && now.id.equals(profile.id)) {
                    saveProfiles(Profiles.replace(Profiles.load(this), now.asKids(false)));
                }
            }));
        } else {
            labels.add(getString(R.string.kids_make_kids));
            actions.add(() -> makeKids(profile.id));
        }
        if (at > 0) {
            labels.add(getString(R.string.profile_move_up));
            actions.add(() -> saveProfiles(Profiles.move(Profiles.load(this), profile.id, -1)));
        }
        if (at < roster.size() - 1) {
            labels.add(getString(R.string.profile_move_down));
            actions.add(() -> saveProfiles(Profiles.move(Profiles.load(this), profile.id, 1)));
        }
        // A PIN is set freely, but changing or removing one asks for it first, as do a new name or colour. A kids
        // profile has none: a parent PIN stands in for it.
        boolean ownPin = Profiles.hasPin(this, profile.id);
        if (!profile.kids && ownPin) {
            labels.add(getString(R.string.profile_pin_change));
            actions.add(() -> PinPad.check(this, profile, () -> PinPad.create(this, profile,
                    () -> openProfile(profile))));
            labels.add(getString(R.string.profile_pin_remove));
            actions.add(() -> PinPad.check(this, profile, () -> {
                // The last parent PIN stays while a kids profile needs it to be left.
                List<Profiles.Profile> now = Profiles.load(this);
                java.util.Set<String> pinned = Profiles.pinnedIds(this, now);
                pinned.remove(profile.id);
                if (!Profiles.kidsSafe(now, pinned)) {
                    say(getString(R.string.kids_last_parent_pin));
                    return;
                }
                Profiles.savePin(this, profile.id, null);
                openProfile(profile);
            }));
        } else if (!profile.kids) {
            labels.add(getString(R.string.profile_pin_set));
            actions.add(() -> PinPad.create(this, profile, () -> openProfile(profile)));
        }
        labels.add(getString(R.string.profile_delete));
        // Deleting a profile with a PIN asks for it too (PinPad.check goes straight on without one), and a kids
        // profile asks for a parent PIN.
        actions.add(() -> unlock(profile, () -> deleteProfile(profile)));
        new Panel(this)
                .setTitle(ProfilePicker.displayName(this, profile))
                .setItems(labels.toArray(new String[0]), (dialog, which) -> actions.get(which).run())
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    private static int accountLabel(TvAccounts.Mode mode) {
        switch (mode) {
            case OWN: return R.string.account_own;
            case SHARED: return R.string.account_shared;
            default: return R.string.account_none;
        }
    }

    /** Which Polaris account a profile uses: its own, the TV's, or none. */
    private void openAccount(Profiles.Profile profile) {
        TvAccounts.Mode[] modes = TvAccounts.Mode.values();
        String[] names = new String[modes.length];
        for (int i = 0; i < modes.length; i++) names[i] = getString(accountLabel(modes[i]));
        TvAccounts.Mode current = TvAccounts.mode(this, profile);
        new Panel(this)
                .setTitle(getString(R.string.account_title, ProfilePicker.displayName(this, profile)))
                .setSingleChoiceItems(names, current.ordinal(), (dialog, which) -> {
                    dialog.dismiss();
                    chooseAccount(profile, current, modes[which]);
                })
                .setNegativeButton(android.R.string.cancel, (dialog, which) -> openProfiles())
                .show();
    }

    private void chooseAccount(Profiles.Profile profile, TvAccounts.Mode from, TvAccounts.Mode to) {
        boolean hasOwn = PolarisLink.connected(this, profile.id);
        if (to == TvAccounts.Mode.OWN) {
            // Nothing changes until the sign-in is approved; picked again, the screen shows the account.
            if (from == to || !hasOwn) {
                startActivity(new Intent(this, PolarisActivity.class)
                        .putExtra(PolarisActivity.EXTRA_SLOT, profile.id));
            } else {
                useAccount(profile.id, to);
            }
            return;
        }
        if (!hasOwn) {
            useAccount(profile.id, to);
            return;
        }
        new Panel(this)
                .setMessage(getString(R.string.account_remove_confirm, ProfilePicker.displayName(this, profile)))
                .setPositiveButton(android.R.string.ok, (dialog, which) -> {
                    removeOwnAccount(profile.id);
                    useAccount(profile.id, to);
                })
                .setNegativeButton(android.R.string.cancel, (dialog, which) -> openProfiles())
                .show();
    }

    private void useAccount(String profileId, TvAccounts.Mode mode) {
        TvAccounts.setMode(this, profileId, mode);
        changed();
        // The TV's account chosen before the TV has one: offer the way to link it.
        if (mode == TvAccounts.Mode.SHARED && !PolarisLink.connected(this, TvAccounts.SHARED)) {
            startActivity(new Intent(this, PolarisActivity.class)
                    .putExtra(PolarisActivity.EXTRA_SLOT, TvAccounts.SHARED));
            return;
        }
        openProfiles();
    }

    /** Ends only that profile's sign-in, on the instance when it can be reached and on this TV either way. */
    private void removeOwnAccount(String profileId) {
        Context app = getApplicationContext();
        PolarisLink link = PolarisLink.load(app, profileId);
        // Gone from this TV at once, so nothing reads it while the instance is being told.
        PolarisLink.forget(app, profileId);
        if (link != null) new Thread(link::disconnect, "polaris-disconnect").start();
    }

    /** The name for a new profile ({@code profile} null, then the colour) or a new name for one. */
    private void askProfileName(Profiles.Profile profile) {
        if (profile == null && !Profiles.canAdd(Profiles.load(this))) {
            say(getString(R.string.profile_full));
            return;
        }
        EditText field = new EditText(this);
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
        field.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(Profiles.NAME_MAX)});
        field.setHint(R.string.profile_name_hint);
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        if (profile != null) {
            field.setText(profile.name);
            field.setSelection(field.length());
        }
        new Panel(this)
                .setTitle(R.string.profile_name_title)
                .setView(field)
                .setPositiveButton(android.R.string.ok, (dialog, which) -> {
                    String name = Profiles.cleanName(field.getText().toString());
                    if (name.isEmpty()) {
                        say(getString(R.string.profile_name_empty));
                    } else if (profile == null) {
                        pickAvatar(null, name);
                    } else if (!name.equals(profile.name) || !profile.named) {
                        Profiles.Profile now = Profiles.active(Profiles.load(this), profile.id);
                        if (now != null && now.id.equals(profile.id)) {
                            saveProfiles(Profiles.replace(Profiles.load(this), now.renamed(name)));
                        }
                    }
                })
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    /** The colour for a new profile called {@code newName}, or a new colour for {@code profile}. */
    private void pickAvatar(Profiles.Profile profile, String newName) {
        String[] names = new String[Profiles.AVATARS.length];
        int checked = 0;
        for (int i = 0; i < names.length; i++) {
            names[i] = getString(AVATAR_NAMES[i]);
            if (profile != null && Profiles.AVATARS[i].equals(profile.avatar)) checked = i;
        }
        new Panel(this)
                .setTitle(R.string.profile_avatar_title)
                .setSingleChoiceItems(names, profile == null ? -1 : checked, (dialog, which) -> {
                    dialog.dismiss();
                    String key = Profiles.AVATARS[which];
                    List<Profiles.Profile> roster = Profiles.load(this);
                    if (profile == null) {
                        String id = java.util.UUID.randomUUID().toString();
                        List<Profiles.Profile> added = Profiles.add(roster, id, newName, key);
                        if (added == null) {
                            say(getString(R.string.profile_full));
                            return;
                        }
                        Profiles.save(this, added);
                        ProfileSession.reload();
                        refreshProfilesRow();
                        askKind(id);
                        return;
                    }
                    Profiles.Profile now = Profiles.active(roster, profile.id);
                    if (now != null && now.id.equals(profile.id) && !key.equals(now.avatar)) {
                        saveProfiles(Profiles.replace(roster, now.withAvatar(key)));
                    }
                })
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    private void deleteProfile(Profiles.Profile profile) {
        if (Profiles.load(this).size() <= 1) {
            say(getString(R.string.profile_delete_last));
            return;
        }
        new Panel(this)
                .setMessage(getString(R.string.profile_delete_confirm, ProfilePicker.displayName(this, profile)))
                .setPositiveButton(R.string.profile_delete, (dialog, which) -> {
                    List<Profiles.Profile> left = Profiles.remove(Profiles.load(this), profile.id);
                    if (left == null) {
                        say(getString(R.string.profile_delete_last));
                        return;
                    }
                    // Not the last profile with a parent PIN while a kids profile still needs one to be left.
                    if (!Profiles.kidsSafe(left, Profiles.pinnedIds(this, left))) {
                        say(getString(R.string.kids_last_parent_delete));
                        return;
                    }
                    if (profile.id.equals(Profiles.linkedId(this))) Profiles.setLinked(this, null);
                    deleteSharedPreferences(Profiles.recentsFile(profile.id));
                    removeOwnAccount(profile.id);
                    TvAccounts.clearMode(this, profile.id);
                    Profiles.savePin(this, profile.id, null);
                    saveProfiles(left);
                })
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    /** Runs {@code then} once the profile is unlocked: its own PIN, or a parent PIN for a kids profile. */
    private void unlock(Profiles.Profile profile, Runnable then) {
        if (profile.kids) PinPad.checkParent(this, then);
        else PinPad.check(this, profile, then);
    }

    /** A new profile: a standard one, or a kids one (which then asks for a parent PIN and its apps). */
    private void askKind(String id) {
        new Panel(this)
                .setTitle(R.string.kids_kind_title)
                .setItems(new String[]{getString(R.string.kids_kind_standard), getString(R.string.kids_kind_kids)},
                        (dialog, which) -> {
                            if (which == 1) {
                                makeKids(id);
                                return;
                            }
                            Profiles.Profile added = Profiles.active(Profiles.load(this), id);
                            if (added != null && added.id.equals(id)) openAccount(added);
                        })
                .setOnCancelListener(dialog -> openProfiles())
                .show();
    }

    /**
     * Turns a profile into a kids profile. There has to be a parent PIN (a profile that is not a kids profile, with
     * a PIN) to leave it by, so without one this shows how to set one first; with one, that PIN is asked for.
     * The profile's own PIN goes: a kids profile never asks for it.
     */
    private void makeKids(String id) {
        List<Profiles.Profile> roster = Profiles.load(this);
        Profiles.Profile profile = Profiles.active(roster, id);
        if (profile == null || !profile.id.equals(id)) return;
        java.util.Set<String> pinned = Profiles.pinnedIds(this, roster);
        pinned.remove(id);
        List<Profiles.Profile> after = Profiles.replace(roster, profile.asKids(true));
        if (!Profiles.kidsSafe(after, pinned)) {
            askParentPinFirst(profile, after);
            return;
        }
        PinPad.checkParent(this, () -> {
            List<Profiles.Profile> now = Profiles.load(this);
            Profiles.Profile current = Profiles.active(now, id);
            if (current == null || !current.id.equals(id)) return;
            Profiles.savePin(this, id, null);
            // A kids profile has an account only when somebody chooses one for it as a kids profile.
            removeOwnAccount(id);
            TvAccounts.clearMode(this, id);
            Profiles.save(this, Profiles.replace(now, current.asKids(true)));
            ProfileSession.reload();
            refreshProfilesRow();
            pickKidsApps(id);
        });
    }

    /** No parent PIN yet: offers to set one on a profile that is not a kids profile, then goes on to make it. */
    private void askParentPinFirst(Profiles.Profile kid, List<Profiles.Profile> after) {
        List<Profiles.Profile> adults = new ArrayList<>();
        for (Profiles.Profile p : after) if (!p.kids) adults.add(p);
        if (adults.isEmpty()) {
            new Panel(this)
                    .setMessage(R.string.kids_needs_adult)
                    .setPositiveButton(R.string.profile_add, (d, w) -> askProfileName(null))
                    .setNegativeButton(android.R.string.cancel, (d, w) -> openProfiles())
                    .show();
            return;
        }
        Runnable pick = () -> {
            if (adults.size() == 1) {
                PinPad.create(this, adults.get(0), () -> makeKids(kid.id));
                return;
            }
            String[] names = new String[adults.size()];
            for (int i = 0; i < names.length; i++) names[i] = ProfilePicker.displayName(this, adults.get(i));
            new Panel(this)
                    .setTitle(R.string.kids_parent_pick_set)
                    .setItems(names, (d, which) -> PinPad.create(this, adults.get(which), () -> makeKids(kid.id)))
                    .setNegativeButton(android.R.string.cancel, null)
                    .show();
        };
        new Panel(this)
                .setMessage(getString(R.string.kids_needs_parent_pin, ProfilePicker.displayName(this, kid)))
                .setPositiveButton(R.string.profile_pin_set, (d, w) -> pick.run())
                .setNegativeButton(android.R.string.cancel, (d, w) -> openProfiles())
                .show();
    }

    /**
     * The apps a kids profile may open from Home, ticked from what is installed (TV apps and phone apps alike).
     * Packages on the list that are no longer installed are kept, so an app put back later is on it again.
     */
    private void pickKidsApps(String id) {
        Profiles.Profile profile = Profiles.active(Profiles.load(this), id);
        if (profile == null || !profile.id.equals(id) || !profile.kids) return;
        PackageManager pm = getPackageManager();
        java.util.Map<String, String> labels = new java.util.HashMap<>();
        for (String category : new String[]{Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER}) {
            for (ResolveInfo ri : pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(category), 0)) {
                if (ri.activityInfo == null || !ri.activityInfo.exported) continue;
                String pkg = ri.activityInfo.packageName;
                if (pkg.equals(getPackageName()) || labels.containsKey(pkg)) continue;
                labels.put(pkg, Cards.cleanLabel(String.valueOf(ri.loadLabel(pm)), pkg));
            }
        }
        List<String> packages = new ArrayList<>(labels.keySet());
        Collections.sort(packages, (a, b) -> labels.get(a).compareToIgnoreCase(labels.get(b)));
        String[] names = new String[packages.size()];
        boolean[] checked = new boolean[packages.size()];
        for (int i = 0; i < names.length; i++) {
            names[i] = labels.get(packages.get(i));
            checked[i] = profile.apps.contains(packages.get(i));
        }
        if (names.length == 0) {
            say(getString(R.string.kids_apps_none_installed));
            return;
        }
        String name = ProfilePicker.displayName(this, profile);
        new Panel(this)
                .setTitle(getString(R.string.kids_apps_title, name))
                .setMultiChoiceItems(names, checked, (dialog, which, on) -> checked[which] = on)
                .setPositiveButton(R.string.kids_apps_save, (dialog, which) -> {
                    java.util.Set<String> kept = new java.util.TreeSet<>();
                    for (String pkg : profile.apps) if (!labels.containsKey(pkg)) kept.add(pkg);
                    for (int i = 0; i < checked.length; i++) if (checked[i]) kept.add(packages.get(i));
                    List<Profiles.Profile> now = Profiles.load(this);
                    Profiles.Profile current = Profiles.active(now, id);
                    if (current == null || !current.id.equals(id) || !current.kids) return;
                    Profiles.save(this, Profiles.replace(now, current.withApps(kept)));
                    ProfileSession.reload();
                    refreshProfilesRow();
                    int shown = 0;
                    for (boolean on : checked) if (on) shown++;
                    new Panel(this)
                            .setMessage(getString(R.string.kids_apps_saved, shown, name))
                            .setPositiveButton(android.R.string.ok, (d, w) -> openProfiles())
                            .setOnCancelListener(d -> openProfiles())
                            .show();
                })
                .setNegativeButton(android.R.string.cancel, (dialog, which) -> openProfiles())
                .show();
    }

    /** Keeps the roster, has the launcher read the active profile again, and goes back to the list. */
    private void saveProfiles(List<Profiles.Profile> roster) {
        Profiles.save(this, roster);
        ProfileSession.reload();
        refreshProfilesRow();
        openProfiles();
    }

    private void openLanguages() {
        // Following the account is the first entry's doing, so that is the one marked.
        String current = followsAccount() ? "" : Config.load(this).locale;
        String[] names = new String[LANGUAGES.length];
        int checked = 0;
        for (int i = 0; i < LANGUAGES.length; i++) {
            names[i] = i == 0 && LauncherLocale.parse(PolarisLink.accountLocale(this)) != null
                    ? accountLanguageLabel() : languageLabel(LANGUAGES[i]);
            if (LANGUAGES[i].equalsIgnoreCase(current == null ? "" : current.trim())) checked = i;
        }
        final int was = checked;
        new Panel(this)
                .setTitle(R.string.language_title)
                .setSingleChoiceItems(names, checked, (dialog, which) -> {
                    dialog.dismiss();
                    if (which == was) return;
                    choices.edit().putString(Config.LANGUAGE_KEY, LANGUAGES[which]).commit();
                    changed();
                    // Every screen wraps its context in the language when it starts, this one included.
                    recreate();
                })
                .setNegativeButton(android.R.string.cancel, null)
                .show();
    }

    /** What Follow theme clears: the choices a theme has a say in. */
    private static final String[] ON_TV_CHOICES = {"columns", Config.ROWS_BELOW_DOCK_KEY, "animations", "advanced_effects",
            Config.WALLPAPER_CHOICE_KEY, Config.DOCK_OPACITY_KEY, Config.CLOCK_FORMAT_KEY, OpenOnStart.KEY,
            Config.IDLE_MINUTES_KEY, ClockScene.PICTURE_KEY};

    private boolean hasOnTvChoices() {
        for (String key : ON_TV_CHOICES) if (choices.contains(key)) return true;
        return false;
    }

    private void open(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException e) {
            Toast.makeText(this, R.string.not_available, Toast.LENGTH_LONG).show();
        }
    }
}
