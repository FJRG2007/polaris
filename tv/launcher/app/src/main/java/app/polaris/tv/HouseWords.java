package app.polaris.tv;

/** The words Polaris sends for a state, a mode or a fan speed, as this TV's strings. Named here rather than
 *  looked up by name, so the release build's resource shrinker keeps them. */
final class HouseWords {

    private HouseWords() {}

    static int of(String key) {
        switch (key) {
            case "house_state_on": return R.string.house_state_on;
            case "house_state_off": return R.string.house_state_off;
            case "house_state_locked": return R.string.house_state_locked;
            case "house_state_unlocked": return R.string.house_state_unlocked;
            case "house_state_unlatched": return R.string.house_state_unlatched;
            case "house_state_moving": return R.string.house_state_moving;
            case "house_state_jammed": return R.string.house_state_jammed;
            case "house_state_uncalibrated": return R.string.house_state_uncalibrated;
            case "house_mode_cool": return R.string.house_mode_cool;
            case "house_mode_heat": return R.string.house_mode_heat;
            case "house_mode_dry": return R.string.house_mode_dry;
            case "house_mode_fan": return R.string.house_mode_fan;
            case "house_mode_auto": return R.string.house_mode_auto;
            case "house_fan_auto": return R.string.house_fan_auto;
            case "house_fan_low": return R.string.house_fan_low;
            case "house_fan_medium-low": return R.string.house_fan_medium_low;
            case "house_fan_medium": return R.string.house_fan_medium;
            case "house_fan_medium-high": return R.string.house_fan_medium_high;
            case "house_fan_high": return R.string.house_fan_high;
            default: return 0;
        }
    }
}
