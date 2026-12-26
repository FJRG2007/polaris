package app.polaris.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

import java.util.Arrays;

@RunWith(RobolectricTestRunner.class)
public class HouseModelTest {

    private static HouseModel.Device device(String json) throws JSONException {
        return HouseModel.device(new JSONObject("{\"id\":\"d\",\"name\":\"n\"," + json + "}"));
    }

    @Test
    public void readsAHouseAndSaysWhenThereIsNone() throws JSONException {
        assertTrue(HouseModel.parse("{\"available\":false}").devices.isEmpty());
        HouseModel.House house = HouseModel.parse("{\"available\":true,\"devices\":[{\"id\":\"d\",\"name\":\"Lamp\","
                + "\"room\":\"Hall\",\"state\":null}],\"routines\":[{\"id\":\"r\",\"name\":\"Night\"}],\"more\":3}");
        assertEquals("Hall", house.devices.get(0).room);
        assertNull(house.devices.get(0).state);
        assertEquals("Night", house.routines.get(0).name);
        assertEquals(3, house.more);
    }

    @Test
    public void okSwitchesLocksOrDoesNothing() throws JSONException {
        assertEquals("turn-off", HouseModel.pressAction(device("\"state\":\"on\",\"actions\":[\"turn-on\",\"turn-off\"]")));
        assertEquals("turn-on", HouseModel.pressAction(device("\"state\":\"off\",\"actions\":[\"turn-on\",\"turn-off\"]")));
        assertEquals("lock", HouseModel.pressAction(device("\"state\":\"unlocked\",\"actions\":[\"lock\"]")));
        assertNull(HouseModel.pressAction(device("\"state\":\"locked\",\"actions\":[\"lock\"]")));
        assertNull(HouseModel.pressAction(device("\"actions\":[]")));
    }

    @Test
    public void brightnessStaysInRange() throws JSONException {
        assertEquals(100, HouseModel.nextBrightness(device("\"brightness\":{\"level\":95}"), 1));
        assertEquals(1, HouseModel.nextBrightness(device("\"brightness\":{\"level\":5}"), -1));
        assertEquals(60, HouseModel.nextBrightness(device("\"brightness\":{\"level\":null}"), 1));
    }

    @Test
    public void temperatureStaysOnTheUnitsGrid() throws JSONException {
        String unit = "\"climate\":{\"min\":16,\"max\":30,\"step\":0.5,\"target\":%s}";
        assertEquals(22.5, HouseModel.nextTemperature(device(String.format(unit, "22")), 1), 0);
        assertEquals(30, HouseModel.nextTemperature(device(String.format(unit, "30")), 1), 0);
        assertEquals(16, HouseModel.nextTemperature(device(String.format(unit, "16")), -1), 0);
        assertEquals(23, HouseModel.nextTemperature(device(String.format(unit, "null")), 1), 0);
    }

    @Test
    public void choicesGoRound() {
        assertEquals("heat", HouseModel.nextChoice(Arrays.asList("cool", "heat"), "cool"));
        assertEquals("cool", HouseModel.nextChoice(Arrays.asList("cool", "heat"), "heat"));
        assertEquals("cool", HouseModel.nextChoice(Arrays.asList("cool", "heat"), null));
    }

    @Test
    public void aCommandCarriesOnlyWhatItsActionTakes() throws JSONException {
        JSONObject dim = new JSONObject(HouseModel.command("set-brightness", "d", 40));
        assertEquals(40, dim.getInt("level"));
        assertEquals(3, dim.length());
        JSONObject run = new JSONObject(HouseModel.command("run-routine", "r", null));
        assertEquals("r", run.getString("routineId"));
        assertEquals(2, run.length());
    }
}
