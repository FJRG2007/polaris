import XCTest
@testable import Polaris

final class ControlsTests: XCTestCase {
    private func control(_ actions: [String], state: String? = nil, kind: String = "device") -> Control {
        Control(id: "1", kind: kind, type: "x", name: "x", state: state, online: true, favorite: false, actions: actions)
    }

    func testOnePressDoesTheObviousThing() {
        XCTAssertEqual(control(["turn-on", "turn-off"], state: "on").primaryAction, "turn-off")
        XCTAssertEqual(control(["turn-on", "turn-off"], state: "off").primaryAction, "turn-on")
        XCTAssertEqual(control(["lock", "unlock", "open"], state: "locked").primaryAction, "unlock")
        XCTAssertEqual(control(["lock", "unlock"], state: "unlocked").primaryAction, "lock")
        XCTAssertEqual(control(["open"]).primaryAction, "open")
        XCTAssertEqual(control(["turn-on", "turn-off"], state: "off", kind: "scene").primaryAction, "turn-on")
        XCTAssertNil(control([]).primaryAction)
    }

    func testADoorLinkOnlyNamesAnEntry() {
        let id = "0190a000-0000-7000-8000-000000000001"
        XCTAssertEqual(DoorLink.read("polaris://places/action?device=\(id)&action=unlock")?.device, id)
        XCTAssertNil(DoorLink.read("polaris://places/action?device=\(id)&action=turn-on"))
        XCTAssertNil(DoorLink.read("polaris://places/action?device=abc&action=unlock"))
        XCTAssertNil(DoorLink.read("polaris://open?device=\(id)&action=unlock"))
    }
}
