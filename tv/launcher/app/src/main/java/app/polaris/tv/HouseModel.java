package app.polaris.tv;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * The house as {@code /api/tv/house} answers it, and what each remote key means on a device. No views and no
 * network, so it is all tested on its own.
 */
final class HouseModel {

    static final int BRIGHTNESS_STEP = 10;

    static final class Device {
        String id;
        String name;
        String kind;
        String place;
        String room;
        String state;
        boolean online;
        final List<String> actions = new ArrayList<>();
        boolean dims;
        /** 1 to 100, or -1 when the light has not said. */
        int brightness = -1;
        boolean climate;
        String mode;
        String fan;
        final List<String> modes = new ArrayList<>();
        final List<String> fans = new ArrayList<>();
        /** NaN when the unit has not said. */
        double target = Double.NaN;
        double current = Double.NaN;
        double min;
        double max;
        double step;
        String unit;
        String reading;

        boolean can(String action) {
            return actions.contains(action);
        }
    }

    static final class Routine {
        String id;
        String name;
        String place;
    }

    static final class House {
        boolean available;
        final List<Device> devices = new ArrayList<>();
        final List<Routine> routines = new ArrayList<>();
        int more;
    }

    private HouseModel() {}

    static House parse(String body) throws JSONException {
        JSONObject answer = new JSONObject(body);
        House house = new House();
        house.available = answer.getBoolean("available");
        if (!house.available) return house;
        JSONArray devices = answer.getJSONArray("devices");
        for (int i = 0; i < devices.length(); i++) house.devices.add(device(devices.getJSONObject(i)));
        JSONArray routines = answer.getJSONArray("routines");
        for (int i = 0; i < routines.length(); i++) {
            JSONObject row = routines.getJSONObject(i);
            Routine routine = new Routine();
            routine.id = row.getString("id");
            routine.name = row.getString("name");
            routine.place = text(row, "place");
            house.routines.add(routine);
        }
        house.more = Math.max(0, answer.optInt("more"));
        return house;
    }

    static Device device(JSONObject row) throws JSONException {
        Device device = new Device();
        device.id = row.getString("id");
        device.name = row.getString("name");
        device.kind = row.optString("kind");
        device.place = text(row, "place");
        device.room = text(row, "room");
        device.state = text(row, "state");
        device.online = row.optBoolean("online");
        words(row.optJSONArray("actions"), device.actions);
        device.reading = text(row, "reading");
        JSONObject brightness = row.optJSONObject("brightness");
        if (brightness != null) {
            device.dims = true;
            double level = brightness.optDouble("level");
            if (!Double.isNaN(level)) device.brightness = (int) Math.round(level);
        }
        JSONObject climate = row.optJSONObject("climate");
        if (climate != null) {
            device.climate = true;
            device.mode = text(climate, "mode");
            device.fan = text(climate, "fan");
            words(climate.optJSONArray("modes"), device.modes);
            words(climate.optJSONArray("fans"), device.fans);
            device.target = climate.optDouble("target");
            device.current = climate.optDouble("current");
            device.min = climate.optDouble("min");
            device.max = climate.optDouble("max");
            device.step = climate.optDouble("step", 1);
            device.unit = climate.optString("unit", "C");
        }
        return device;
    }

    private static String text(JSONObject json, String name) {
        Object value = json.opt(name);
        return value instanceof String && !((String) value).isEmpty() ? (String) value : null;
    }

    private static void words(JSONArray from, List<String> into) {
        for (int i = 0; from != null && i < from.length(); i++) into.add(from.optString(i));
    }

    /** What OK does on a device's row, or null when it does nothing. */
    static String pressAction(Device device) {
        if ("on".equals(device.state) && device.can("turn-off")) return "turn-off";
        if (device.can("turn-on")) return "turn-on";
        if (device.can("turn-off")) return "turn-off";
        if (device.can("lock") && !"locked".equals(device.state)) return "lock";
        return device.can("stop") ? "stop" : null;
    }

    /** Whether Left and Right change something on this row. */
    static boolean adjustable(Device device) {
        return (device.dims && device.can("set-brightness")) || (device.climate && device.can("set-temperature"));
    }

    /** The brightness one press of Left ({@code -1}) or Right ({@code 1}) asks for. */
    static int nextBrightness(Device device, int direction) {
        int from = device.brightness < 0 ? 50 : device.brightness;
        return Math.max(1, Math.min(100, from + direction * BRIGHTNESS_STEP));
    }

    /** The temperature one press asks for, kept on the unit's own grid and inside its range. */
    static double nextTemperature(Device device, int direction) {
        double step = device.step > 0 ? device.step : 1;
        double from = Double.isNaN(device.target) ? (device.min + device.max) / 2 : device.target;
        double steps = Math.round((from - device.min) / step) + (Double.isNaN(device.target) ? 0 : direction);
        double last = Math.floor((device.max - device.min) / step + 1e-6);
        return device.min + Math.max(0, Math.min(last, steps)) * step;
    }

    /** The choice after {@code now}, round to the first. */
    static String nextChoice(List<String> choices, String now) {
        return choices.isEmpty() ? null : choices.get((choices.indexOf(now) + 1) % choices.size());
    }

    /** Shows a command on the row before Polaris answers. */
    static void apply(Device device, String action, Object value) {
        switch (action) {
            case "turn-on": device.state = "on"; break;
            case "turn-off": device.state = "off"; break;
            case "lock": device.state = "locked"; break;
            case "set-brightness": device.brightness = (Integer) value; device.state = "on"; break;
            case "set-temperature": device.target = (Double) value; break;
            case "set-mode": device.mode = (String) value; break;
            case "set-fan": device.fan = (String) value; break;
            default: break;
        }
    }

    /** The body of one command; {@code value} only for the actions that carry one. */
    static String command(String action, String id, Object value) {
        try {
            JSONObject body = new JSONObject().put("action", action);
            body.put(action.equals("run-routine") ? "routineId" : "deviceId", id);
            if (action.equals("set-brightness")) body.put("level", value);
            if (action.equals("set-temperature")) body.put("target", value);
            if (action.equals("set-mode")) body.put("mode", value);
            if (action.equals("set-fan")) body.put("fan", value);
            return body.toString();
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    /** "Kitchen", "Home - Kitchen" when there is more than one place, or null for a device in neither. */
    static String section(Device device, boolean severalPlaces) {
        if (severalPlaces && device.place != null && device.room != null) return device.place + " - " + device.room;
        return device.room != null ? device.room : device.place;
    }
}
