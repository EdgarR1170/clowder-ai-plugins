import Foundation

/// Something made once and shared, whose making can fail: the plain-http content rule every web view puts on before
/// it loads anything (`PlainHTTPBlock` in the app). Generic so the order is tested without WebKit.
@MainActor
public final class SharedOnce<Value> {
    public typealias Make = @MainActor (_ done: @escaping @MainActor (Value?) -> Void) -> Void

    private let make: Make
    private var value: Value?
    private var waiting: [@MainActor (Value) -> Void] = []
    private var making = false

    public init(make: @escaping Make) {
        self.make = make
    }

    /// Calls `body` with the value: at once when it is made, otherwise when a making succeeds. Starts one if none
    /// is running. A failed making keeps `body` waiting; the next `whenReady` or `retry` makes it again.
    public func whenReady(_ body: @escaping @MainActor (Value) -> Void) {
        if let value {
            body(value)
            return
        }
        waiting.append(body)
        start()
    }

    /// Makes it again after a failure, for whoever is still waiting. Nothing happens when it is made, a making is
    /// running, or nobody waits.
    public func retry() {
        guard !waiting.isEmpty else { return }
        start()
    }

    private func start() {
        guard value == nil, !making else { return }
        making = true
        make { [weak self] made in
            guard let self else { return }
            self.making = false
            guard let made else { return }
            self.value = made
            let ready = self.waiting
            self.waiting = []
            for body in ready { body(made) }
        }
    }
}

/// One web view's pages behind a rule that must be on before anything loads: nothing loads until the rule is on,
/// then the latest page, once; after that every page loads at once. While a failed rule is waiting, every new
/// page (and `retry`) asks for it again, so a web view that keeps living is not left empty for good.
@MainActor
public final class RuledPageLoader<Rule> {
    private let rule: SharedOnce<Rule>
    private let install: @MainActor (Rule) -> Void
    private let load: @MainActor (String) -> Void
    private var page: String?
    private var waiting = false
    public private(set) var isRuled = false

    public init(
        rule: SharedOnce<Rule>,
        install: @escaping @MainActor (Rule) -> Void,
        load: @escaping @MainActor (String) -> Void
    ) {
        self.rule = rule
        self.install = install
        self.load = load
    }

    /// Shows `html`: now when the rule is on, otherwise once it is.
    public func show(_ html: String) {
        page = html
        if isRuled {
            load(html)
            return
        }
        if waiting {
            rule.retry()
            return
        }
        waiting = true
        rule.whenReady { [weak self] made in
            guard let self else { return }
            self.waiting = false
            self.install(made)
            self.isRuled = true
            if let page = self.page { self.load(page) }
        }
    }

    /// For an update that brought no new page: asks for the rule again when it is not on yet.
    public func retry() {
        if !isRuled { rule.retry() }
    }
}
