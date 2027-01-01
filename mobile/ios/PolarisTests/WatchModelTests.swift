import XCTest

final class WatchModelTests: XCTestCase {
    func testAddressBecomesAnOrigin() {
        XCTAssertEqual(serverOrigin(" Polaris.Example.com/polar "), "https://polaris.example.com")
        XCTAssertEqual(serverOrigin("http://192.168.1.5:3000"), "http://192.168.1.5:3000")
        XCTAssertNil(serverOrigin("http://polaris.example.com"))
        XCTAssertNil(serverOrigin("https://user@polaris.example.com"))
        XCTAssertNil(serverOrigin(""))
    }

    func testSentencesAreSaidAsTheyEnd() {
        var sentences = Sentences()
        XCTAssertEqual(sentences.add("It is 3.14 "), [])
        XCTAssertEqual(sentences.add("now. And"), ["It is 3.14 now."])
        XCTAssertEqual(sentences.add(" more\nlast"), ["And more"])
        XCTAssertEqual(sentences.rest(), "last")
        XCTAssertNil(sentences.rest())
    }

    func testHomeAndQuestionDecode() throws {
        let json = #"{"waiting":1,"agents":[{"id":"a","title":"T","project":"web","state":"waiting","at":"2027-01-01T10:00:00.000Z"}],"projects":[]}"#
        XCTAssertEqual(try JSONDecoder().decode(Home.self, from: Data(json.utf8)).waiting, 1)
    }

    func testFiguresAndRefusals() {
        XCTAssertEqual(percentLeft(30.4), 70)
        XCTAssertEqual(percentLeft(140), 0)
        XCTAssertNil(percentLeft(nil))
        XCTAssertEqual(errorKey(status: 409, code: "answered"), "error.answered")
        XCTAssertEqual(errorKey(status: 401, code: nil), "error.signedOut")
    }
}
