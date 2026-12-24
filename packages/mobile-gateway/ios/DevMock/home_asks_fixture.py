"""What waits for the owner on the mock's home, and his answers to it.

As on the host, what waits on home is an item of the mailbox under the same id, and it is answered by the mailbox's own
actions (`POST /v1/todo/actions`), for the version he saw. The mock serves these items by id only
(`GET /v1/todo/items/<id>`), not in the `GET /v1/todo` list, so a test of the mailbox keeps the list it seeds.
"""

import time

LEAVES_HOME = ("mark_done", "ignore", "ignore_decision", "not_now")
PUT_OFF_MS = 3 * 24 * 3600 * 1000


def now_ms():
    return int(time.time() * 1000)


def with_source_hashes(home):
    """Every waiting item names the words it was drawn from, as the host's do (one in the fixture leaves that out)."""
    for item in home["waiting"]:
        item.setdefault("sourceHash", "demo-%s-v1" % item["id"])
    return home


def in_his_order(stars):
    """The host's order: what waits for him or is new, the running, the pinned, the rest; the folded stay last."""
    def group(star):
        if star.get("waiting") or star.get("unread"):
            return 0
        if star.get("running") or star["status"]["kind"] in ("thinking", "working", "replying"):
            return 1
        return 2 if star.get("homePinned") else 3
    ordered = sorted((s for s in stars if not s.get("folded")), key=group) + [s for s in stars if s.get("folded")]
    for rank, star in enumerate(ordered, 1):
        star["rank"] = rank
    return ordered


class HomeAsks:
    """The part of the mock's state that answers for what waits on home. `self.home`, `self.lock`, `self.run`,
    `next_version`, `emit` and `home_body` are the state's own."""

    def start_asks(self):
        self.answered_asks = {}        # id -> {"item", "index", "how", "until"}: off home by his answer
        self.ask_undo = {}             # undoId -> ids it brings back
        self.ask_delay_ms = 0          # dev: the next answer takes this long
        self.ask_fail = None           # dev: how the next answer goes wrong: "refused" | "lost" | "landed"

    def ask_item(self, item):
        """The mailbox's item for a waiting item of home."""
        out = {
            "id": item["id"], "version": item["sourceHash"], "threadId": item["conversationId"],
            "threadTitle": item["conversationName"], "catId": (item.get("cat") or {}).get("id"), "at": item["at"],
        }
        if item["kind"] == "mention":
            out.update(kind="mention", group="mentions", ask=item.get("ask"), mention={
                "messageId": item.get("messageId") or item["id"], "content": item["text"], "sourceHash": item["sourceHash"],
                "thread": {"leadId": item["id"], "open": 1},
            })
        else:
            out.update(kind="decision", group="decisions", ask=item["line"], sourceHash=item["sourceHash"], decision={
                "decisionRef": item["id"], "kind": "judgment", "summary": item["text"], "linkedNeedsMe": [],
            })
        return out

    def read_ask(self, item_id):
        """The item read again from its producer; None when home never listed it."""
        with self.lock:
            read = {"v": 1, "ownerUserId": "owner_demo", "id": item_id, "readAt": now_ms()}
            waiting = next((w for w in self.home["waiting"] if w["id"] == item_id), None)
            if waiting:
                return {**read, "state": "open", "item": self.ask_item(waiting)}
            left = self.answered_asks.get(item_id)
            if not left:
                return None
            item, how = self.ask_item(left["item"]), left["how"]
            if how in ("mark_done", "ignore"):
                reason = "done" if how == "mark_done" else "ignored"
                return {**read, "state": "settled", "settled": {"kind": "mention", "handledReason": reason}}
            if how == "ignore_decision":
                return {**read, "state": "open", "hiddenBy": "personal_ignore", "item": item}
            where = item if item["kind"] == "decision" else item["mention"]
            if how == "not_now":
                where["snoozedUntil"] = left["until"]
            else:
                item["group"] = "quiet"
                where["judgement"] = {"needsOwner": False, "reason": "", "by": "owner", "at": left["until"]}
            return {**read, "state": "open", "item": item}

    def answer_asks(self, body):
        """`POST /v1/todo/actions` on what home lists: (status, answer, headers); None when it names none of it."""
        action, targets = body.get("action"), body.get("items") or []
        ids = [t["id"] for t in targets]
        if any(self.read_ask(i) is None for i in ids) or not ids:
            return None
        if action in ("undo_ignore", "restore_decision"):
            back = self.ask_undo.pop(body.get("undoId"), []) if action == "undo_ignore" else ids
            self._bring_back(back)
            return 200, self._result(action, "done", ids), {}
        delay, self.ask_delay_ms = self.ask_delay_ms, 0
        if delay:
            # Dev: a slow answer, with a home pushed meanwhile that still lists the items.
            time.sleep(delay / 2000)
            self.emit("home", self.home_body())
            time.sleep(delay / 2000)
        fail, self.ask_fail = self.ask_fail, None
        if fail == "lost":
            return self._no_answer()
        if fail == "refused":
            return 200, self._result(action, "not_done", ids, reason="not_applicable"), {}
        with self.lock:
            versions = {w["id"]: w["sourceHash"] for w in self.home["waiting"]}
            changed = any(versions.get(t["id"]) != t.get("version") for t in targets)
        if changed:
            return 200, self._result(action, "not_done", ids, reason="changed"), {}
        if action not in LEAVES_HOME and not (action == "set_verdict" and body.get("needsOwner") is False):
            return 200, self._result(action, "not_done", ids, reason="not_applicable"), {}
        gone = self._take_off(action, ids)
        out = self._result(action, "done", ids)
        if action in ("mark_done", "ignore"):
            out["undoId"] = "undo_demo_%d" % now_ms()
            self.ask_undo[out["undoId"]] = gone
        version = self.next_version()
        self.emit("home", self.home_body())
        if fail == "landed":
            return self._no_answer()
        return 200, out, {"x-home-run": str(self.run), "x-home-version": str(version)}

    @staticmethod
    def _no_answer():
        return 503, {"code": "upstream_unavailable", "message": "Cat Café is not reachable on this Mac right now"}, {}

    def _result(self, action, outcome, ids, reason=None):
        out = {"v": 1, "action": action, "outcome": outcome, "items": [self.read_ask(i) for i in ids]}
        return {**out, "reason": reason} if reason else out

    def _take_off(self, action, ids):
        """Off home. 「处理了」 and 「忽略」 on an @ close the earlier ones of its conversation with it."""
        with self.lock:
            named = [w for w in self.home["waiting"] if w["id"] in ids]
            def leaves(w):
                return w["id"] in ids or (action in ("mark_done", "ignore") and w["kind"] == "mention" and any(
                    n["conversationId"] == w["conversationId"] and w["at"] <= n["at"] for n in named))
            gone = []
            for index, w in enumerate(self.home["waiting"]):
                if leaves(w):
                    until = now_ms() + PUT_OFF_MS if action == "not_now" else now_ms()
                    self.answered_asks[w["id"]] = {"item": w, "index": index, "how": action, "until": until}
                    gone.append(w["id"])
            self.home["waiting"] = [w for w in self.home["waiting"] if w["id"] not in gone]
            self.recount_waiting()
            return gone

    def _bring_back(self, ids):
        with self.lock:
            left = sorted((self.answered_asks.pop(i) for i in ids if i in self.answered_asks), key=lambda x: x["index"])
            for one in left:
                self.home["waiting"].insert(one["index"], one["item"])
            self.recount_waiting()
        self.emit("home", self.home_body())

    def recount_waiting(self):
        """Every star and moon says what waits there now."""
        for star in self.home["stars"]:
            own = [w for w in self.home["waiting"] if w["conversationId"] == star["id"]]
            star["needsYou"] = len(own)
            star["waiting"] = {"count": len(own), "oldestAt": min(w["at"] for w in own)} if own else None
            star["why"] = [w for w in star["why"] if w["kind"] != "waiting"] + ([{"kind": "waiting"}] if own else [])
            for kid in star.get("kids", []):
                kid["waiting"] = any(w["conversationId"] == kid["id"] for w in self.home["waiting"])

    def add_waiting(self, count, cid):
        """Dev: many made-up waiting items in one conversation, a second apart, the newest an hour old."""
        with self.lock:
            star = next((x for x in self.home["stars"] if x["id"] == cid), None)
            base = now_ms() - 3600_000
            for i in range(count):
                self.home["waiting"].append({
                    "id": f"wait_demo_bulk_{i:04d}", "kind": "mention", "conversationId": cid,
                    "conversationName": star["name"] if star else cid, "cat": star["cat"] if star else None,
                    "line": f"示例：第 {i + 1} 件", "text": f"示例：第 {i + 1} 件等你看。", "messageId": None, "at": base - i * 1000,
                    "sourceHash": f"demo-bulk-{i:04d}-v1",
                })
            self.recount_waiting()
        self.emit("home", self.home_body())

    def edit_ask(self, item_id, text):
        """Dev: the cat edited its message; the mailbox says so, a home the phone holds does not yet."""
        with self.lock:
            item = next((w for w in self.home["waiting"] if w["id"] == item_id), None)
            if item is None:
                return False
            item.update(text=text, line=text.split("\n")[0], ask=None, sourceHash="demo-%s-edited-%d" % (item_id, now_ms()))
            return True
