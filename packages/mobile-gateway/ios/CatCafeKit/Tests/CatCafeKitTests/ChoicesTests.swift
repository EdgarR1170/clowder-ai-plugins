import Foundation
import XCTest
@testable import CatCafeKit

/// Ported from the host web's `components/__tests__/interactive-block.test.ts`, `interactive-block-group.test.ts` and
/// `RichBlocks.groupBlocks`: the phone sends the web's words and groups the web's blocks. Words are the web tests' own.
final class ChoicesTests: XCTestCase {
    private typealias Choice = MessageBlock.Choice
    private typealias Option = MessageBlock.Choice.Option

    private func choice(_ type: Choice.Kind, _ options: [Option], id: String = "c", title: String? = nil, template: String? = nil,
                        groupId: String? = nil, autoGroup: Bool? = nil) -> Choice {
        Choice(id: id, interactiveType: type, title: title, options: options, messageTemplate: template, autoGroup: autoGroup, groupId: groupId)
    }

    private func say(_ c: Choice, _ ids: [String], custom: String? = nil) -> String {
        Choices.selectionMessage(c, selectedIds: ids, customText: custom)
    }

    func testSelectionWordsAreTheWebs() {
        let a = Option(id: "a", label: "方案 A")
        XCTAssertEqual(say(choice(.select, [a, Option(id: "b", label: "方案 B")]), ["a"]), "我选了：方案 A")
        XCTAssertEqual(say(choice(.select, [a], title: "选一个方案"), ["a"]), "我选了：方案 A（选一个方案）")
        XCTAssertEqual(say(choice(.multiSelect, [Option(id: "n", label: "Node.js"), Option(id: "p", label: "pnpm")]), ["n", "p"]), "我选了：Node.js, pnpm")
        XCTAssertEqual(say(choice(.cardGrid, [Option(id: "box", label: "猫猫盲盒", emoji: "🎲")]), ["box"]), "我选了：🎲 猫猫盲盒")
        let confirm = [Option(id: "__confirm__", label: "确认"), Option(id: "__cancel__", label: "取消")]
        XCTAssertEqual(say(choice(.confirm, confirm), ["__confirm__"]), "确认")
        XCTAssertEqual(say(choice(.confirm, confirm), ["__cancel__"]), "取消")
        XCTAssertEqual(say(choice(.confirm, confirm, title: "确认部署到生产环境？"), ["__confirm__"]), "确认 — 确认部署到生产环境？")
        XCTAssertEqual(say(choice(.confirm, confirm, title: "删除分支？"), ["__cancel__"]), "取消 — 删除分支？")
        // A confirm without the reserved ids: its first option confirms.
        XCTAssertEqual(say(choice(.confirm, [Option(id: "yes", label: "好"), Option(id: "no", label: "不")]), ["yes"]), "确认")
        XCTAssertEqual(say(choice(.select, [Option(id: "a", label: "宪宪")], template: "我选了 {selection} 作为引导猫"), ["a"]), "我选了 宪宪 作为引导猫")
        XCTAssertEqual(say(choice(.select, [Option(id: "a", label: "宪宪")], template: "{selection} 和 {selection}"), ["a"]), "宪宪 和 {selection}")
        let abc = [Option(id: "a", label: "A"), Option(id: "b", label: "B"), Option(id: "c", label: "C")]
        XCTAssertEqual(say(choice(.multiSelect, abc), ["c", "a"]), "我选了：C, A")
        XCTAssertEqual(say(choice(.select, [Option(id: "other", label: "我有其他想法")]), ["other"], custom: "我觉得应该用 5 组"), "我有其他想法：我觉得应该用 5 组")
        XCTAssertEqual(say(choice(.select, [Option(id: "other", label: "其他")], title: "Hub 分几组"), ["other"], custom: "六组最好"), "其他：六组最好（Hub 分几组）")
        XCTAssertEqual(say(choice(.select, [a]), ["a"], custom: ""), "我选了：方案 A")
    }

    func testGroupWordsJoinEachAnsweredChoice() {
        let one = choice(.select, [Option(id: "a", label: "A")], id: "q1", title: "问题一")
        let two = choice(.confirm, [Option(id: "__confirm__", label: "确认"), Option(id: "__cancel__", label: "取消")], id: "q2", title: "删库？")
        let dinner = choice(.cardGrid, [Option(id: "hot", label: "火锅", emoji: "🍲")], id: "q3", template: "晚饭吃 {selection}！")
        XCTAssertEqual(Choices.groupMessage([one, two, dinner], selections: ["q1": ["a"], "q2": ["__cancel__"], "q3": ["hot"]]),
                       "我选了：A（问题一）\n取消 — 删库？\n晚饭吃 🍲 火锅！")
        XCTAssertEqual(Choices.groupMessage([one, two], selections: ["q2": ["__cancel__"]]), "取消 — 删库？")
        XCTAssertEqual(Choices.groupMessage([one, two], selections: [:]), "")
        let other = choice(.select, [Option(id: "o", label: "其他", customInput: true)], id: "q4")
        XCTAssertEqual(Choices.groupMessage([other], selections: ["q4": ["o"]], customTexts: ["q4": "都行"]), "其他：都行")
    }

    func testBlocksGroupAsTheWebLaysThemOut() {
        let card = MessageBlock.card(MessageBlock.Card(title: "卡片"))
        func block(_ id: String, groupId: String? = nil, autoGroup: Bool? = nil) -> MessageBlock {
            .choice(choice(.select, [Option(id: "a", label: "A")], id: id, groupId: groupId, autoGroup: autoGroup))
        }
        func shape(_ items: [Choices.Item]) -> [String] {
            items.map { item in
                switch item {
                case .block(let index, _): "block\(index)"
                case .group(let id, let choices): "\(id):\(choices.map(\.id).joined(separator: ","))"
                }
            }
        }
        // Two or more adjacent ungrouped choices batch at the first; a lone one stays itself.
        XCTAssertEqual(shape(Choices.layout([block("a"), block("b"), card, block("c")])), ["__auto_a:a,b", "block2", "block3"])
        // `autoGroup: false` keeps a choice on its own and breaks the run.
        XCTAssertEqual(shape(Choices.layout([block("a", autoGroup: false), block("b"), block("c")])), ["block0", "__auto_b:b,c"])
        // An explicit group gathers its members at the first one, wherever they are; it breaks an auto run too.
        XCTAssertEqual(shape(Choices.layout([block("a", groupId: "g"), block("b"), card, block("c", groupId: "g"), block("d")])),
                       ["g:a,c", "block1", "block2", "block4"])
        XCTAssertEqual(shape(Choices.layout([card])), ["block0"])
    }

    func testClosedAndDirectActionChoices() throws {
        let json = """
        {"kind":"interactive","id":"c","interactiveType":"select","options":[
          {"id":"a","label":"A","action":{"type":"callback","endpoint":"/api/demo"}},{"id":"b","label":"B"}]}
        """
        guard case .choice(let direct) = try JSONDecoder().decode(MessageBlock.self, from: Data(json.utf8)) else { return XCTFail("not a choice") }
        XCTAssertFalse(Choices.sends(direct, selectedIds: ["a"]))
        XCTAssertTrue(Choices.sends(direct, selectedIds: ["b"]))
        XCTAssertFalse(Choices.isClosed(direct))
        var retired = direct
        retired.options[0].action?.endpoint = "/api/auto-dream/life-settings/decision"
        XCTAssertTrue(Choices.isClosed(retired))
        var runtime = direct
        runtime.runtimeDecision = true
        XCTAssertTrue(Choices.isClosed(runtime))
        XCTAssertTrue(Choices.groupAnswered(id: "codex-async-question-1", [direct, runtime]) { $0.runtimeDecision == true })
        XCTAssertFalse(Choices.groupAnswered(id: "__auto_c", [direct, runtime]) { $0.runtimeDecision == true })
    }

    func testDecodingKeepsTheFieldsAndFallsBackOnUnknownTypes() throws {
        let json = """
        [{"kind":"interactive","id":"c","interactiveType":"multi-select","title":"T","description":"D","maxSelect":2,
          "allowRandom":true,"messageTemplate":"{selection}","disabled":true,"selectedIds":["a"],"autoGroup":false,"groupId":"g",
          "runtimeDecision":true,"options":[{"id":"a","label":"A","emoji":"🎲","icon":"cat","description":"d","group":"G",
          "customInput":true,"customInputPlaceholder":"p"}],"futureField":1},
         {"kind":"interactive","id":"x","interactiveType":"slider","options":[{"id":"a","label":"A"}],"title":"Slider"},
         {"kind":"interactive","id":"y","interactiveType":"select","options":[]}]
        """
        let blocks = try JSONDecoder().decode([MessageBlock].self, from: Data(json.utf8))
        guard case .choice(let c) = blocks[0] else { return XCTFail("not a choice") }
        XCTAssertEqual(c.interactiveType, .multiSelect)
        XCTAssertEqual([c.title, c.description, c.messageTemplate, c.groupId], ["T", "D", "{selection}", "g"])
        XCTAssertEqual([c.maxSelect], [2])
        XCTAssertEqual([c.allowRandom, c.disabled, c.autoGroup, c.runtimeDecision], [true, true, false, true])
        XCTAssertEqual(c.selectedIds, ["a"])
        XCTAssertEqual(c.options.first, { () -> Option in
            var o = Option(id: "a", label: "A", emoji: "🎲", description: "d", group: "G", customInput: true, customInputPlaceholder: "p")
            o.icon = "cat"
            return o
        }())
        XCTAssertEqual(blocks[1], .unsupported(title: "Slider"))
        XCTAssertEqual(blocks[2], .unsupported(title: nil))
        let again = try JSONDecoder().decode(MessageBlock.self, from: JSONEncoder().encode(blocks[0]))
        XCTAssertEqual(again, blocks[0])

        let message = """
        {"id":"m","conversationId":"t","author":{"kind":"cat","catId":"opus55"},"text":"悄悄","at":1,"whisperTo":["opus55"]}
        """
        XCTAssertEqual(try JSONDecoder().decode(Message.self, from: Data(message.utf8)).whisperTo, ["opus55"])
        let plain = #"{"id":"m","conversationId":"t","author":{"kind":"cat","catId":"opus55"},"text":"x","at":1,"whisperTo":[]}"#
        XCTAssertNil(try JSONDecoder().decode(Message.self, from: Data(plain.utf8)).whisperTo)
    }

    /// The web reads a title, description, template, option emoji or option description with JS truthiness: an empty
    /// one counts as none, in the words and on screen. A custom-input placeholder is read with `??`: an empty one stays.
    func testEmptyStringsCountAsNoneAsOnTheWeb() throws {
        let json = """
        {"kind":"interactive","id":"c","interactiveType":"select","title":"","description":"","messageTemplate":"",
         "options":[{"id":"a","label":"A","emoji":"","description":"","customInputPlaceholder":""}]}
        """
        guard case .choice(let c) = try JSONDecoder().decode(MessageBlock.self, from: Data(json.utf8)) else { return XCTFail("not a choice") }
        XCTAssertNil(c.title)
        XCTAssertNil(c.description)
        XCTAssertNil(c.messageTemplate)
        XCTAssertNil(c.options[0].emoji)
        XCTAssertNil(c.options[0].description)
        XCTAssertEqual(c.options[0].customInputPlaceholder, "")
        XCTAssertEqual(say(c, ["a"]), "我选了：A")
        let confirm = #"{"kind":"interactive","id":"k","interactiveType":"confirm","title":"","options":[{"id":"__confirm__","label":"好"}]}"#
        guard case .choice(let k) = try JSONDecoder().decode(MessageBlock.self, from: Data(confirm.utf8)) else { return XCTFail("not a choice") }
        XCTAssertEqual(say(k, ["__confirm__"]), "确认")
        XCTAssertEqual(say(choice(.select, [Option(id: "a", label: "A", emoji: "")], title: "", template: ""), ["a"]), "我选了：A")
        XCTAssertEqual(say(choice(.select, [Option(id: "a", label: "A")], title: ""), ["a"], custom: "x"), "A：x")
    }

    /// The same answer always goes out under the same client id, so sending it again retries that one message.
    func testTheSameAnswerIsSentUnderTheSameClientId() {
        let picks: [(choiceId: String, ids: [String])] = [("tools", ["pen", "ruler"]), ("ship", ["__confirm__"])]
        let one = Choices.answerClientId(messageId: "m", picks: picks, words: "w")
        XCTAssertEqual(one, Choices.answerClientId(messageId: "m", picks: picks, words: "w"))
        XCTAssertNotNil(UUID(uuidString: one), "UUID-shaped")
        XCTAssertEqual(one, one.lowercased())
        XCTAssertNotEqual(one, Choices.answerClientId(messageId: "m", picks: [("tools", ["pen"]), ("ship", ["__confirm__"])], words: "w"))
        XCTAssertNotEqual(one, Choices.answerClientId(messageId: "m2", picks: picks, words: "w"))
        XCTAssertNotEqual(one, Choices.answerClientId(messageId: "m", picks: picks, words: "w2"))
    }
}
