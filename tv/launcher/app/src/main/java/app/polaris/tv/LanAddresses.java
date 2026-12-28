package app.polaris.tv;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * The TV's own private IPv4 addresses, sent on the state poll: a TV that reaches its Polaris through the public
 * address arrives from the router's, so Places cannot match it to the television on the network by that alone.
 */
final class LanAddresses {
    private static final int MAX = 4;
    /** Tunnels, VPNs, mobile data and Wi-Fi Direct: none is the network the house sees this TV on. */
    private static final String[] NOT_LAN = {"tun", "tap", "ppp", "wg", "ipsec", "tailscale", "zt", "dummy", "rmnet", "p2p"};

    /** One network interface, as far as choosing needs it. */
    static final class Link {
        final String name;
        /** Up, and neither loopback, point-to-point nor virtual. */
        final boolean usable;
        final List<InetAddress> addresses;

        Link(String name, boolean usable, List<InetAddress> addresses) {
            this.name = name;
            this.usable = usable;
            this.addresses = addresses;
        }
    }

    private LanAddresses() {
    }

    static List<String> pick(List<Link> links) {
        Set<String> found = new LinkedHashSet<>();
        for (Link link : links) {
            if (!link.usable || tunnel(link.name)) continue;
            for (InetAddress address : link.addresses) {
                // Site-local is 10/8, 172.16/12 and 192.168/16: loopback, link-local and public are none of them.
                if (address instanceof Inet4Address && address.isSiteLocalAddress() && found.size() < MAX) {
                    found.add(address.getHostAddress());
                }
            }
        }
        return new ArrayList<>(found);
    }

    private static boolean tunnel(String name) {
        for (String prefix : NOT_LAN) if (name.startsWith(prefix)) return true;
        return false;
    }

    /** {@code path} with the addresses as its {@code lan} parameter; unchanged when there is nothing to say. */
    static String with(String path, List<String> addresses) {
        if (addresses.isEmpty()) return path;
        return path + (path.indexOf('?') < 0 ? '?' : '&') + "lan=" + String.join(",", addresses);
    }

    static List<String> current() {
        List<Link> links = new ArrayList<>();
        try {
            for (NetworkInterface card : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                boolean usable = card.isUp() && !card.isLoopback() && !card.isPointToPoint() && !card.isVirtual();
                links.add(new Link(card.getName(), usable, Collections.list(card.getInetAddresses())));
            }
        } catch (SocketException | RuntimeException unreadable) {
            // Some firmwares refuse the list; the poll goes without it.
            return new ArrayList<>();
        }
        return pick(links);
    }
}
