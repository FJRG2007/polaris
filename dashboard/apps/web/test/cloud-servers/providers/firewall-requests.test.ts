import { describe, expect, it } from "vitest";
import { parseXml } from "@polaris-app/cloud-servers/src/lib/xml";
import { firewallBody } from "@polaris-app/cloud-servers/src/lib/providers/gcp";
import { priorityFor, securityRule } from "@polaris-app/cloud-servers/src/lib/providers/azure";
import { ownedRules, permissionParams } from "@polaris-app/cloud-servers/src/lib/providers/aws";

const ssh = { protocol: "tcp", from: 22, to: 22 } as const;
const game = { protocol: "udp", from: 27015, to: 27016 } as const;

describe("AWS security group requests", () => {
    it("opens each rule to every IPv4 and IPv6 source, marked as Polaris's", () => {
        expect(permissionParams([ssh, game])).toEqual({
            "IpPermissions.1.IpProtocol": "tcp",
            "IpPermissions.1.FromPort": "22",
            "IpPermissions.1.ToPort": "22",
            "IpPermissions.1.IpRanges.1.CidrIp": "0.0.0.0/0",
            "IpPermissions.1.IpRanges.1.Description": "polaris",
            "IpPermissions.1.Ipv6Ranges.1.CidrIpv6": "::/0",
            "IpPermissions.1.Ipv6Ranges.1.Description": "polaris",
            "IpPermissions.2.IpProtocol": "udp",
            "IpPermissions.2.FromPort": "27015",
            "IpPermissions.2.ToPort": "27016",
            "IpPermissions.2.IpRanges.1.CidrIp": "0.0.0.0/0",
            "IpPermissions.2.IpRanges.1.Description": "polaris",
            "IpPermissions.2.Ipv6Ranges.1.CidrIpv6": "::/0",
            "IpPermissions.2.Ipv6Ranges.1.Description": "polaris"
        });
    });

    it("reads back only the rules Polaris marked, over either family", () => {
        const document = parseXml(`<item><ipPermissions>
            <item><ipProtocol>tcp</ipProtocol><fromPort>22</fromPort><toPort>22</toPort>
                <ipRanges><item><cidrIp>0.0.0.0/0</cidrIp><description>polaris</description></item></ipRanges></item>
            <item><ipProtocol>udp</ipProtocol><fromPort>27015</fromPort><toPort>27016</toPort>
                <ipv6Ranges><item><cidrIpv6>::/0</cidrIpv6><description>polaris</description></item></ipv6Ranges></item>
            <item><ipProtocol>tcp</ipProtocol><fromPort>3306</fromPort><toPort>3306</toPort>
                <ipRanges><item><cidrIp>0.0.0.0/0</cidrIp><description>office</description></item></ipRanges></item>
            <item><ipProtocol>tcp</ipProtocol><fromPort>5432</fromPort><toPort>5432</toPort>
                <ipRanges><item><cidrIp>203.0.113.0/24</cidrIp><description>polaris</description></item></ipRanges></item>
            <item><ipProtocol>-1</ipProtocol></item>
        </ipPermissions></item>`);
        expect(ownedRules(document)).toEqual([ssh, game]);
    });
});

describe("Azure security rule requests", () => {
    it("writes one inbound allow rule per protocol with every port range", () => {
        expect(securityRule("udp", [ssh, game], "10.0.0.4", 1100)).toEqual({
            properties: {
                description: "polaris",
                priority: 1100,
                direction: "Inbound",
                access: "Allow",
                protocol: "Udp",
                sourceAddressPrefix: "*",
                sourcePortRange: "*",
                destinationAddressPrefix: "10.0.0.4",
                destinationPortRanges: ["27015-27016"]
            }
        });
    });

    it("writes nothing for a protocol with no open port", () => {
        expect(securityRule("udp", [ssh], "10.0.0.4", 1100)).toBeNull();
    });

    it("keeps a rule's priority and otherwise takes the first free one", () => {
        const existing = {
            properties: {
                securityRules: [
                    { name: "SSH", properties: { priority: 1000 } },
                    { name: "polaris-fw-vm-tcp", properties: { priority: 1200 } },
                    { name: "other", properties: { priority: 1100 } }
                ]
            }
        };
        expect(priorityFor("polaris-fw-vm-tcp", existing)).toBe(1200);
        expect(priorityFor("polaris-fw-vm-udp", existing)).toBe(1101);
    });
});

describe("GCP firewall requests", () => {
    it("writes one ingress rule per address family over every protocol", () => {
        expect(firewallBody("vm", "v4", [ssh, game])).toEqual({
            name: "polaris-fw-vm-v4",
            description: "polaris",
            network: "global/networks/default",
            direction: "INGRESS",
            priority: 1000,
            sourceRanges: ["0.0.0.0/0"],
            targetTags: ["polaris-fw-vm"],
            allowed: [
                { IPProtocol: "tcp", ports: ["22"] },
                { IPProtocol: "udp", ports: ["27015-27016"] }
            ]
        });
        expect(firewallBody("vm", "v6", [ssh])).toMatchObject({
            name: "polaris-fw-vm-v6",
            sourceRanges: ["::/0"],
            allowed: [{ IPProtocol: "tcp", ports: ["22"] }]
        });
    });
});
