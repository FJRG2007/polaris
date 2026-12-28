package app.polaris.tv;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/** Which of a TV's addresses it tells its Polaris. */
public class LanAddressesTest {

    private static LanAddresses.Link link(String name, boolean usable, String... addresses) throws UnknownHostException {
        List<InetAddress> parsed = new ArrayList<>();
        for (String address : addresses) parsed.add(InetAddress.getByName(address));
        return new LanAddresses.Link(name, usable, parsed);
    }

    @Test
    public void onlyPrivateIpv4OfRealNetworks() throws UnknownHostException {
        assertEquals(Arrays.asList("192.168.1.20", "10.0.0.5"), LanAddresses.pick(Arrays.asList(
                link("lo", false, "127.0.0.1"),
                link("tun0", true, "10.8.0.2"),
                link("p2p-wlan0-0", true, "192.168.49.1"),
                link("wlan0", true, "fe80::1", "169.254.3.4", "192.168.1.20"),
                link("eth0", true, "203.0.113.9", "10.0.0.5", "192.168.1.20"))));
    }

    @Test
    public void atMostFour() throws UnknownHostException {
        assertEquals(4, LanAddresses.pick(Collections.singletonList(
                link("eth0", true, "10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5"))).size());
    }

    @Test
    public void writtenAsOneParameter() {
        List<String> two = Arrays.asList("192.168.1.20", "10.0.0.5");
        assertEquals("/s?v=1&lan=192.168.1.20,10.0.0.5", LanAddresses.with("/s?v=1", two));
        assertEquals("/s?lan=192.168.1.20,10.0.0.5", LanAddresses.with("/s", two));
        assertEquals("/s", LanAddresses.with("/s", Collections.emptyList()));
    }
}
