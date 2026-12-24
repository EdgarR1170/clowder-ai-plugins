import Foundation
import XCTest
@testable import CatCafeKit

final class SpeechTests: XCTestCase {
    func testStreamsUntilAssetBoundaryAndNeverPlaysAudioTwice() throws {
        var audio = SpeechPackets()
        let packet = try audio.accept(#"data: {"type":"chunk","audioBase64":"YWJj","chunkIndex":0}"#)
        XCTAssertEqual(packet, .bytes(Data("abc".utf8)))
        XCTAssertNil(try audio.accept(#"data: {"type":"asset","assetId":"a.wav","pcmChunkCount":1}"#))
        XCTAssertEqual(try audio.accept(#"data: {"type":"asset","assetId":"b.wav"}"#), .asset("b.wav"))
        XCTAssertThrowsError(try audio.accept(#"data: {"type":"error"}"#))
        XCTAssertThrowsError(try audio.accept(#"data: {"type":"chunk","audioBase64":"YWJj","chunkIndex":3}"#))
    }
}
