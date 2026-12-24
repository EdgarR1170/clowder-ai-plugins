import CryptoKit
import Foundation

extension MessageBlock {
    /// A choice the cat asks the owner (host `RichInteractiveBlock`, passed through by the gateway as the host checks it).
    /// Answered as the web chat answers it: the selection's words go to the asking cat, then the block's state is saved.
    public struct Choice: Codable, Hashable, Sendable {
        public enum Kind: String, Codable, Sendable {
            case select
            case multiSelect = "multi-select"
            case cardGrid = "card-grid"
            case confirm
        }

        public struct Option: Codable, Hashable, Sendable, Identifiable {
            public struct Action: Codable, Hashable, Sendable {
                public var type: String
                public var endpoint: String?
            }

            public var id: String
            public var label: String
            public var emoji: String?
            public var icon: String?
            public var description: String?
            public var group: String?
            public var customInput: Bool?
            public var customInputPlaceholder: String?
            public var action: Action?

            public init(id: String, label: String, emoji: String? = nil, description: String? = nil, group: String? = nil,
                        customInput: Bool? = nil, customInputPlaceholder: String? = nil) {
                self.id = id
                self.label = label
                self.emoji = emoji.nonEmpty
                self.description = description.nonEmpty
                self.group = group
                self.customInput = customInput
                self.customInputPlaceholder = customInputPlaceholder
            }
        }

        public var id: String
        public var interactiveType: Kind
        public var title: String?
        public var description: String?
        public var options: [Option]
        public var maxSelect: Int?
        public var allowRandom: Bool?
        public var messageTemplate: String?
        public var disabled: Bool?
        public var selectedIds: [String]?
        public var autoGroup: Bool?
        public var groupId: String?
        /// Answered on the desktop through a runtime conversation decision: shown read-only here.
        public var runtimeDecision: Bool?

        public init(id: String, interactiveType: Kind, title: String? = nil, options: [Option], maxSelect: Int? = nil,
                    messageTemplate: String? = nil, disabled: Bool? = nil, selectedIds: [String]? = nil,
                    autoGroup: Bool? = nil, groupId: String? = nil) {
            self.id = id
            self.interactiveType = interactiveType
            self.title = title.nonEmpty
            self.options = options
            self.maxSelect = maxSelect
            self.messageTemplate = messageTemplate.nonEmpty
            self.disabled = disabled
            self.selectedIds = selectedIds
            self.autoGroup = autoGroup
            self.groupId = groupId
        }
    }
}

// The web reads these with JS truthiness (`title ? …`, `o.emoji ? …`, `messageTemplate ? …`, `block.title && …`,
// `opt.description && …`): an empty string counts as none. Decoded as none here, so every word and view follows the web.
// (`customInputPlaceholder` is read with `??` there, so an empty one stays.)
extension MessageBlock.Choice {
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: try c.decode(String.self, forKey: .id),
                  interactiveType: try c.decode(Kind.self, forKey: .interactiveType),
                  title: try c.decodeIfPresent(String.self, forKey: .title),
                  options: try c.decode([Option].self, forKey: .options),
                  maxSelect: try c.decodeIfPresent(Int.self, forKey: .maxSelect),
                  messageTemplate: try c.decodeIfPresent(String.self, forKey: .messageTemplate),
                  disabled: try c.decodeIfPresent(Bool.self, forKey: .disabled),
                  selectedIds: try c.decodeIfPresent([String].self, forKey: .selectedIds),
                  autoGroup: try c.decodeIfPresent(Bool.self, forKey: .autoGroup),
                  groupId: try c.decodeIfPresent(String.self, forKey: .groupId))
        description = try c.decodeIfPresent(String.self, forKey: .description).nonEmpty
        allowRandom = try c.decodeIfPresent(Bool.self, forKey: .allowRandom)
        runtimeDecision = try c.decodeIfPresent(Bool.self, forKey: .runtimeDecision)
    }
}

extension MessageBlock.Choice.Option {
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: try c.decode(String.self, forKey: .id),
                  label: try c.decode(String.self, forKey: .label),
                  emoji: try c.decodeIfPresent(String.self, forKey: .emoji),
                  description: try c.decodeIfPresent(String.self, forKey: .description),
                  group: try c.decodeIfPresent(String.self, forKey: .group),
                  customInput: try c.decodeIfPresent(Bool.self, forKey: .customInput),
                  customInputPlaceholder: try c.decodeIfPresent(String.self, forKey: .customInputPlaceholder))
        icon = try c.decodeIfPresent(String.self, forKey: .icon)
        action = try c.decodeIfPresent(Action.self, forKey: .action)
    }
}

private extension Optional where Wrapped == String {
    var nonEmpty: String? { flatMap { $0.isEmpty ? nil : $0 } }
}

/// The web chat's choice rules (`interactive-message.ts`, `InteractiveBlock`, `RichBlocks.groupBlocks`,
/// `InteractiveBlockGroup`), so the phone sends the same words and groups the same blocks.
public enum Choices {
    /// The retired cat-life preview's endpoint: such a choice keeps its history but is never submitted again.
    static let retiredEndpoint = "/api/auto-dream/life-settings/decision"

    /// Web `buildSelectionMessage`: the words that answer one choice. These are the message the cat reads, so they are
    /// the web's words exactly, not the interface language.
    public static func selectionMessage(_ choice: MessageBlock.Choice, selectedIds: [String], customText: String? = nil) -> String {
        if choice.interactiveType == .confirm {
            let confirmId = choice.options.first { $0.id == "__confirm__" }?.id ?? choice.options.first?.id ?? "__confirm__"
            let action = selectedIds.first == confirmId ? "确认" : "取消"
            return choice.title.map { "\(action) — \($0)" } ?? action
        }
        let labels = selectedIds.compactMap { id in choice.options.first { $0.id == id } }
            .map { option in option.emoji.map { "\($0) \(option.label)" } ?? option.label }
        if let customText, !customText.isEmpty {
            let base = labels.isEmpty ? customText : "\(labels.joined(separator: ", "))：\(customText)"
            return choice.title.map { "\(base)（\($0)）" } ?? base
        }
        if let template = choice.messageTemplate {
            // JS `String.replace` with a string pattern replaces the first occurrence only.
            guard let range = template.range(of: "{selection}") else { return template }
            return template.replacingCharacters(in: range, with: labels.joined(separator: ", "))
        }
        let base = "我选了：\(labels.joined(separator: ", "))"
        return choice.title.map { "\(base)（\($0)）" } ?? base
    }

    /// Web `buildGroupMessage`: each answered choice's words, one per line, in order.
    public static func groupMessage(_ choices: [MessageBlock.Choice], selections: [String: [String]], customTexts: [String: String] = [:]) -> String {
        choices.compactMap { choice -> String? in
            guard let selected = selections[choice.id], !selected.isEmpty else { return nil }
            let custom = customTexts[choice.id].flatMap { $0.isEmpty ? nil : $0 }
            return selectionMessage(choice, selectedIds: selected, customText: custom)
        }
        .joined(separator: "\n")
    }

    /// The client id an answer is sent under: the same answer to the same choices always gets the same one, so sending it
    /// again (a second tap, or a tap after a send that was not confirmed) retries that one message instead of sending a
    /// second answer. UUID-shaped, from a SHA-256 of the message, the choices, what was picked and the words.
    public static func answerClientId(messageId: String, picks: [(choiceId: String, ids: [String])], words: String) -> String {
        let parts = [messageId] + picks.map { "\($0.choiceId)=\($0.ids.joined(separator: ","))" } + [words]
        let hex = SHA256.hash(data: Data(parts.joined(separator: "\u{1F}").utf8)).map { String(format: "%02x", $0) }.joined()
        let h = Array(hex.prefix(32))
        return [h[0..<8], h[8..<12], h[12..<16], h[16..<20], h[20..<32]].map { String($0) }.joined(separator: "-")
    }

    /// A choice that cannot be answered from the chat: the retired preview, or one answered through a runtime decision.
    public static func isClosed(_ choice: MessageBlock.Choice) -> Bool {
        choice.runtimeDecision == true
            || choice.options.contains { $0.action?.type == "callback" && $0.action?.endpoint == retiredEndpoint }
    }

    /// Whether picking these options sends an answer: an option that calls an endpoint directly is never sent from
    /// the chat (web `handleSelect`).
    public static func sends(_ choice: MessageBlock.Choice, selectedIds: [String]) -> Bool {
        !choice.options.contains { selectedIds.contains($0.id) && $0.action?.type == "callback" }
    }

    /// One item of a message's blocks as the web lays them out.
    public enum Item: Hashable, Sendable {
        case block(index: Int, MessageBlock)
        /// Choices answered together: an explicit `groupId`, or a run of 2+ adjacent ungrouped choices.
        case group(id: String, [MessageBlock.Choice])
    }

    /// Web `groupBlocks`: explicit groups at their first block; adjacent ungrouped choices (2 or more, not
    /// `autoGroup: false`) batched at the first; everything else as it is.
    public static func layout(_ blocks: [MessageBlock]) -> [Item] {
        func choice(_ block: MessageBlock) -> MessageBlock.Choice? { if case .choice(let c) = block { c } else { nil } }
        var autoGroupOf: [String: String] = [:]
        var autoGroups: [String: [MessageBlock.Choice]] = [:]
        var run: [MessageBlock.Choice] = []
        func closeRun() {
            if run.count >= 2, let first = run.first {
                let id = "__auto_\(first.id)"
                autoGroups[id] = run
                for c in run { autoGroupOf[c.id] = id }
            }
            run = []
        }
        for block in blocks {
            if let c = choice(block), c.groupId == nil, c.autoGroup != false { run.append(c) } else { closeRun() }
        }
        closeRun()

        var explicit: [String: [MessageBlock.Choice]] = [:]
        for block in blocks { if let c = choice(block), let gid = c.groupId { explicit[gid, default: []].append(c) } }

        var items: [Item] = []
        var emitted = Set<String>()
        for (index, block) in blocks.enumerated() {
            if let c = choice(block), let gid = c.groupId {
                if emitted.insert(gid).inserted { items.append(.group(id: gid, explicit[gid] ?? [c])) }
            } else if let c = choice(block), let gid = autoGroupOf[c.id] {
                if emitted.insert(gid).inserted { items.append(.group(id: gid, autoGroups[gid] ?? [c])) }
            } else {
                items.append(.block(index: index, block))
            }
        }
        return items
    }

    /// Web `InteractiveBlockGroup`: a group counts as answered when every choice is; a Codex async question when any is.
    public static func groupAnswered(id: String, _ choices: [MessageBlock.Choice], answered: (MessageBlock.Choice) -> Bool) -> Bool {
        id.hasPrefix("codex-async-question-") ? choices.contains(where: answered) : choices.allSatisfy(answered)
    }
}
