package app.polaris.tv;

import android.app.Activity;
import android.content.Context;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.text.NumberFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The house from the sofa: the Places devices and routines of the linked account, worked with the remote. OK
 * switches or runs, Left and Right dim a light or change a temperature. A change shows at once and is taken back
 * if Polaris refuses it. Nothing is stored on the TV: a lock's state is never shown from memory.
 */
public final class HouseActivity extends Activity {

    private static final long REFRESH_MS = 20_000;
    /** Presses of Left or Right closer together than this are one command. */
    private static final long SETTLE_MS = 600;

    private final Handler main = new Handler(Looper.getMainLooper());
    /** One at a time, in the order pressed. */
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Map<String, Runnable> waiting = new HashMap<>();
    private final Map<String, View> rows = new LinkedHashMap<>();
    private final Runnable refresh = this::load;
    /** Per device, what it was before the first press still waiting on an answer, and how many wait. */
    private final Map<String, HouseModel.Device> baseline = new HashMap<>();
    private final Map<String, Integer> inFlight = new HashMap<>();
    private PolarisLink link;
    private HouseModel.House house;
    private TextView message;
    private LinearLayout list;
    private String shape = "";
    /** Counts commands, so a read that started before one does not undo it on screen. */
    private int commands;
    private volatile boolean closed;

    @Override
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(LauncherLocale.wrap(base));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_house);
        message = findViewById(R.id.houseMessage);
        list = findViewById(R.id.houseList);
        say(getString(R.string.house_loading));
    }

    @Override
    protected void onResume() {
        super.onResume();
        ProfileSession.guardResumed(this);   // a kids profile goes Home, a PIN owed goes to "Who's watching?"
        if (!isFinishing()) load();
    }

    @Override
    protected void onPause() {
        super.onPause();
        ProfileSession.guardPaused(this);
        main.removeCallbacks(refresh);
        // What was pressed still goes.
        for (Runnable pending : new ArrayList<>(waiting.values())) {
            main.removeCallbacks(pending);
            pending.run();
        }
    }

    @Override
    protected void onDestroy() {
        closed = true;
        main.removeCallbacksAndMessages(null);
        worker.shutdown();
        super.onDestroy();
    }

    private void say(String words) {
        message.setText(words);
        message.setVisibility(words == null ? View.GONE : View.VISIBLE);
    }

    private void load() {
        main.removeCallbacks(refresh);
        int before = commands;
        worker.execute(() -> {
            if (link == null) link = PolarisLink.load(this);
            if (link == null) {
                main.post(() -> fail(getString(R.string.polaris_sign_in_lost)));
                return;
            }
            try {
                PolarisFailover.Reply reply = link.house();
                if (reply.status == 401) {
                    main.post(() -> fail(getString(R.string.polaris_sign_in_lost)));
                    return;
                }
                if (!reply.ok()) throw new IOException("Refused: " + reply.status);
                HouseModel.House read = HouseModel.parse(reply.body);
                main.post(() -> show(read, before));
            } catch (IOException | JSONException failed) {
                main.post(() -> {
                    if (closed) return;
                    say(getString(house == null ? R.string.house_unreachable : R.string.house_stale));
                    if (house == null) showRetry();
                    main.postDelayed(refresh, REFRESH_MS);
                });
            }
        });
    }

    private void fail(String words) {
        if (closed) return;
        house = null;
        list.removeAllViews();
        rows.clear();
        shape = "";
        say(words);
    }

    private void showRetry() {
        if (rows.containsKey("retry")) return;
        View row = row("retry");
        text(row, getString(R.string.house_retry), "");
        row.setOnClickListener(v -> {
            say(getString(R.string.house_loading));
            load();
        });
        row.requestFocus();
    }

    private void show(HouseModel.House read, int before) {
        if (closed) return;
        main.removeCallbacks(refresh);
        main.postDelayed(refresh, REFRESH_MS);
        // A command pressed while this was read is newer than it.
        if (house != null && (before != commands || !waiting.isEmpty())) return;
        PolarisLink.rememberHouse(this, read.available);
        if (!read.available) {
            fail(getString(R.string.house_empty));
            return;
        }
        house = read;
        say(read.more > 0 ? getString(R.string.house_more, read.more) : null);
        render();
    }

    /** Rows are rebuilt only when what there is changes, so a refresh never moves the focus. */
    private void render() {
        boolean severalPlaces = false;
        String first = null;
        for (HouseModel.Device device : house.devices) {
            if (first == null) first = device.place;
            else if (device.place != null && !first.equals(device.place)) severalPlaces = true;
        }
        Map<String, List<HouseModel.Device>> sections = new LinkedHashMap<>();
        for (HouseModel.Device device : house.devices) {
            String section = HouseModel.section(device, severalPlaces);
            if (section == null) section = getString(R.string.house_no_room);
            if (!sections.containsKey(section)) sections.put(section, new ArrayList<HouseModel.Device>());
            sections.get(section).add(device);
        }
        StringBuilder now = new StringBuilder();
        for (Map.Entry<String, List<HouseModel.Device>> section : sections.entrySet()) {
            now.append(section.getKey());
            for (HouseModel.Device device : section.getValue())
                now.append(device.id).append(device.modes.size()).append('.').append(device.fans.size());
        }
        for (HouseModel.Routine routine : house.routines) now.append(routine.id).append(routine.name);
        if (!now.toString().equals(shape)) {
            shape = now.toString();
            build(sections);
        }
        for (HouseModel.Device device : house.devices) paint(device);
    }

    private void build(Map<String, List<HouseModel.Device>> sections) {
        String focused = null;
        for (Map.Entry<String, View> entry : rows.entrySet()) {
            if (entry.getValue().hasFocus()) focused = entry.getKey();
        }
        list.removeAllViews();
        rows.clear();
        if (!house.routines.isEmpty()) {
            header(getString(R.string.house_routines));
            for (HouseModel.Routine routine : house.routines) {
                View row = row(routine.id);
                text(row, routine.name, getString(R.string.house_run));
                row.setOnClickListener(v -> run(routine));
            }
        }
        for (Map.Entry<String, List<HouseModel.Device>> section : sections.entrySet()) {
            header(section.getKey());
            for (HouseModel.Device listed : section.getValue()) {
                String id = listed.id;
                View row = row(id);
                row.setOnClickListener(v -> press(id));
                row.setOnKeyListener((v, key, event) -> adjust(id, key, event));
                if (listed.can("set-mode") && !listed.modes.isEmpty()) {
                    row(id + ":mode").setOnClickListener(v -> cycle(id, "set-mode"));
                }
                if (listed.can("set-fan") && !listed.fans.isEmpty()) {
                    row(id + ":fan").setOnClickListener(v -> cycle(id, "set-fan"));
                }
            }
        }
        View again = focused == null ? null : rows.get(focused);
        if (again == null && !rows.isEmpty()) again = rows.values().iterator().next();
        if (again != null) again.requestFocus();
    }

    private void header(String words) {
        TextView title = (TextView) getLayoutInflater().inflate(R.layout.row_house_header, list, false);
        title.setText(words);
        list.addView(title);
    }

    private View row(String key) {
        View row = getLayoutInflater().inflate(R.layout.row_house, list, false);
        list.addView(row);
        rows.put(key, row);
        return row;
    }

    private static void text(View row, String name, String value) {
        ((TextView) row.findViewById(R.id.houseName)).setText(name);
        ((TextView) row.findViewById(R.id.houseValue)).setText(value);
    }

    private HouseModel.Device find(String id) {
        if (house == null) return null;
        for (HouseModel.Device device : house.devices) if (device.id.equals(id)) return device;
        return null;
    }

    private void paint(HouseModel.Device device) {
        View row = rows.get(device.id);
        if (row == null) return;
        List<String> parts = new ArrayList<>();
        if (!device.online) {
            parts.add(getString(R.string.house_offline));
        } else {
            String state = word("house_state_", device.state);
            if (state != null && !"unknown".equals(device.state)) parts.add(state);
            if (device.dims && device.brightness >= 0 && "on".equals(device.state))
                parts.add(NumberFormat.getPercentInstance().format(device.brightness / 100.0));
            if (device.climate && !Double.isNaN(device.target)) parts.add(degrees(device.target, device.unit));
            if (device.climate && !Double.isNaN(device.current))
                parts.add(getString(R.string.house_now, degrees(device.current, device.unit)));
            if (device.reading != null) parts.add(device.reading);
        }
        String value = String.join("  -  ", parts);
        if (HouseModel.adjustable(device) && device.online) value = "<  " + value + "  >";
        text(row, device.name, value);
        // Stays focusable, so the remote can still walk past it and read it.
        row.setAlpha(device.actions.isEmpty() || !device.online ? 0.6f : 1f);
        View mode = rows.get(device.id + ":mode");
        if (mode != null) text(mode, getString(R.string.house_mode, device.name), choice("house_mode_", device.mode));
        View fan = rows.get(device.id + ":fan");
        if (fan != null) text(fan, getString(R.string.house_fan, device.name), choice("house_fan_", device.fan));
    }

    private String degrees(double value, String unit) {
        return NumberFormat.getNumberInstance().format(value) + "\u00b0" + unit;
    }

    /** A word Polaris sends, in this TV's language, or as sent when this build does not know it. */
    private String word(String prefix, String value) {
        if (value == null) return null;
        int id = HouseWords.of(prefix + value);
        return id == 0 ? value : getString(id);
    }

    private String choice(String prefix, String value) {
        String words = word(prefix, value);
        return words == null ? "" : words;
    }

    private void press(String id) {
        HouseModel.Device device = find(id);
        if (device == null) return;
        String action = device.online ? HouseModel.pressAction(device) : null;
        if (action != null) send(device, action, null);
        else say(getString(device.online ? R.string.house_read_only : R.string.house_offline_hint, device.name));
    }

    private void cycle(String id, String action) {
        HouseModel.Device device = find(id);
        if (device == null || !device.online) return;
        boolean mode = action.equals("set-mode");
        String next = HouseModel.nextChoice(mode ? device.modes : device.fans, mode ? device.mode : device.fan);
        if (next != null) send(device, action, next);
    }

    private boolean adjust(String id, int key, KeyEvent event) {
        if (key != KeyEvent.KEYCODE_DPAD_LEFT && key != KeyEvent.KEYCODE_DPAD_RIGHT) return false;
        HouseModel.Device device = find(id);
        if (device == null || !device.online || !HouseModel.adjustable(device)) return false;
        if (event.getAction() != KeyEvent.ACTION_DOWN) return true;
        // Mirrored languages read the other way round.
        int direction = key == KeyEvent.KEYCODE_DPAD_RIGHT ? 1 : -1;
        if (list.getLayoutDirection() == View.LAYOUT_DIRECTION_RTL) direction = -direction;
        boolean light = device.dims && device.can("set-brightness");
        String action = light ? "set-brightness" : "set-temperature";
        Object value = light ? (Object) HouseModel.nextBrightness(device, direction)
                : (Object) HouseModel.nextTemperature(device, direction);
        Runnable previous = waiting.remove(id);
        // What to go back to is what it was before the first press of the run, not before this one.
        HouseModel.Device before = previous == null ? copy(device) : ((Settled) previous).before;
        if (previous != null) main.removeCallbacks(previous);
        HouseModel.apply(device, action, value);
        commands++;
        paint(device);
        Settled settled = new Settled(id, action, value, before);
        waiting.put(id, settled);
        main.postDelayed(settled, SETTLE_MS);
        return true;
    }

    private final class Settled implements Runnable {
        final String id;
        final String action;
        final Object value;
        final HouseModel.Device before;

        Settled(String id, String action, Object value, HouseModel.Device before) {
            this.id = id;
            this.action = action;
            this.value = value;
            this.before = before;
        }

        @Override
        public void run() {
            waiting.remove(id);
            post(HouseModel.command(action, id, value), before);
        }
    }

    /** The fields a command changes, kept to take it back. */
    private static HouseModel.Device copy(HouseModel.Device from) {
        HouseModel.Device kept = new HouseModel.Device();
        kept.id = from.id;
        kept.state = from.state;
        kept.brightness = from.brightness;
        kept.target = from.target;
        kept.mode = from.mode;
        kept.fan = from.fan;
        return kept;
    }

    private void send(HouseModel.Device device, String action, Object value) {
        HouseModel.Device before = copy(device);
        HouseModel.apply(device, action, value);
        commands++;
        say(null);
        paint(device);
        post(HouseModel.command(action, device.id, value), before);
    }

    private void run(HouseModel.Routine routine) {
        say(getString(R.string.house_running, routine.name));
        post(HouseModel.command("run-routine", routine.id, null), null);
    }

    /** {@code before}: the device as it was, or null for a routine. */
    private void post(String body, HouseModel.Device before) {
        if (link == null || worker.isShutdown()) return;
        // While presses on one device are still on their way, the one to go back to is the state before
        // the first of them: a second press's own "before" is the first press's guess, not the device.
        if (before != null) {
            Integer flying = inFlight.get(before.id);
            if (flying == null) baseline.put(before.id, before);
            inFlight.put(before.id, flying == null ? 1 : flying + 1);
        }
        worker.execute(() -> {
            String problem = null;
            try {
                PolarisFailover.Reply reply = link.houseCommand(body);
                if (!reply.ok()) problem = refusal(reply);
            } catch (IOException unreachable) {
                problem = getString(R.string.house_unreachable);
            }
            String failed = problem;
            main.post(() -> {
                if (closed) return;
                HouseModel.Device back = before == null ? null : settle(before.id);
                if (failed == null) {
                    if (before == null) say(getString(R.string.house_started));
                    // Read again soon: a routine or a synced light changed more than the row pressed.
                    main.removeCallbacks(refresh);
                    main.postDelayed(refresh, 3_000);
                    return;
                }
                HouseModel.Device device = back == null ? null : find(back.id);
                if (device != null) {
                    device.state = back.state;
                    device.brightness = back.brightness;
                    device.target = back.target;
                    device.mode = back.mode;
                    device.fan = back.fan;
                    paint(device);
                    // A press before this one may have gone in: read what the device really is now.
                    main.removeCallbacks(refresh);
                    main.post(refresh);
                }
                say(failed);
            });
        });
    }

    /** One press on {@code id} answered: the state to go back to, dropped once none is left in flight. */
    private HouseModel.Device settle(String id) {
        HouseModel.Device back = baseline.get(id);
        Integer flying = inFlight.get(id);
        if (flying == null || flying <= 1) {
            inFlight.remove(id);
            baseline.remove(id);
        } else {
            inFlight.put(id, flying - 1);
        }
        return back;
    }

    private String refusal(PolarisFailover.Reply reply) {
        if (reply.status == 403) return getString(R.string.house_not_allowed);
        if (reply.status == 429) return getString(R.string.house_slow_down);
        try {
            Object why = new JSONObject(reply.body).opt("error");
            if (why instanceof String) return (String) why;
        } catch (JSONException notWords) {
            // Said in the TV's own words below.
        }
        return getString(R.string.house_failed);
    }
}
