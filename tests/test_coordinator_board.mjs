import test from "node:test";
import assert from "node:assert/strict";
import { approve, repoFolder } from "../herdr/mods/coordinator-board/approve.js";
import { cardAgent, goTo, needsYou, parseBoard } from "../herdr/mods/coordinator-board/model.js";
import { asking, questionOf, sendAnswer, questionKey } from "../herdr/mods/coordinator-board/question.js";

const head = "a".repeat(40);
const card = { issue: 1, title: "Example", phase: "review", pr: 2, head, terminal: "t2" };
const delegate = (extra = {}) => ({ address: "t2", state: "live", labels: { "fleet.domain": "web", "fleet.parent": "t1" }, ...extra });
const why = (c, terminal, status) => needsYou(c, cardAgent(c, [terminal], new Map([[terminal.address, status]])));

test("a board keeps its repo folder and counts the cards it cannot show", () => {
  const { board } = parseBoard(JSON.stringify({ repo: "~/src/app", cards: [card, { phase: "nope" }] }));
  assert.equal(board.repo, "~/src/app");
  assert.equal(board.skipped, 1);
});

test("Needs you follows the sidebar's rules", () => {
  assert.equal(why(card, delegate(), "done"), null, "a delegate's done is its coordinator's news");
  assert.equal(why(card, delegate({ labels: {} }), "done"), "finished, not looked at");
  assert.equal(why(card, delegate(), "error"), "agent is asking");
  assert.equal(why(card, delegate({ labels: { "inbox.needs-you": "2 asks" } }), "idle"), "in its inbox: 2 asks");
  assert.equal(why(card, delegate({ labels: { "inbox.stop": "! API error: resume" } }), "idle"), "API error: resume");
  const helper = { address: "t3", state: "live", labels: { "fleet.parent": "t2" }, status: "blocked" };
  const agent = cardAgent(card, [delegate(), helper], new Map());
  assert.equal(needsYou(card, agent), "a helper is asking");
  assert.deepEqual(asking(card, agent), { terminal: "t3" });
});

test("a declared waiter is idle", () => {
  const waiter = delegate({
    labels: { "fleet.waiting.a1": "1" }, report: { msg: "1 shell still running" }, records: { a1: { state: "working" } },
  });
  assert.equal(cardAgent(card, [waiter], new Map([["t2", "working"]])).status, "idle");
});

test("a sub-agent without a pane is peeked at", () => {
  assert.deepEqual(goTo("t2", [delegate()], []), { command: "terminal.peek" });
  assert.deepEqual(goTo("t2", [delegate()], [{ terminal: "t2" }]), { command: "pane.focus" });
});

test("the repo folder is the card's, the board's, else the terminal's on its machine", () => {
  assert.deepEqual(repoFolder({ repo: "/srv/one" }, "/srv/two", null, "/h"), { cwd: "/srv/one" });
  assert.deepEqual(repoFolder({}, "~/app", null, "/h"), { cwd: "/h/app" });
  assert.deepEqual(repoFolder({}, null, { address: "vps/t2", cwd: "/srv/x" }, "/h"), { cwd: "/srv/x", on: "vps" });
  assert.equal(repoFolder({}, "relative/path", null, "/h"), null);
  assert.equal(repoFolder({}, null, null, "/h"), null);
});

function deps(overrides = {}) {
  const sent = [];
  const records = new Map();
  return {
    sent,
    exec: async (command, args) => {
      if (command === "gh") return { code: 0, stdout: JSON.stringify({ state: "OPEN", headRefOid: head }) };
      sent.push(args);
      return { code: 0, stdout: "", stderr: "" };
    },
    folder: () => ({ cwd: "/srv/app" }),
    agentOf: () => ({ live: true, status: "idle" }),
    record: (key) => records.get(key) ?? null,
    setRecord: (key, state) => records.set(key, state),
    cancelled: () => false,
    ...overrides,
  };
}

test("approve sends once, and nothing when it cannot check the PR", async () => {
  const ok = deps();
  assert.equal((await approve(card, ok)).sent, true);
  assert.equal((await approve(card, ok)).sent, false);
  assert.deepEqual(ok.sent, [["send", "t2", "approve #2"]]);
  for (const bad of [{ folder: () => null }, { agentOf: () => ({ live: true, status: "working" }) }, { cancelled: () => true }]) {
    const d = deps(bad);
    assert.equal((await approve(card, d)).sent, false);
    assert.deepEqual(d.sent, []);
  }
  const moved = deps();
  assert.equal((await approve({ ...card, head: "b".repeat(40) }, moved)).sent, false);
  assert.deepEqual(moved.sent, []);
});

test("an answer is sent as typed, and not to a blocked session", async () => {
  const asked = { ...card, question: "Which one?" };
  const info = { live: true, status: "idle", msg: "", since: null, stop: "", asks: "" };
  const shown = questionOf(asked, "t2", info);
  const d = deps({ readCards: async () => [asked], infoOf: () => info });
  assert.equal((await sendAnswer({ card: asked, terminal: "t2", shown, answer: "--force\nplease" }, d)).sent, true);
  assert.deepEqual(d.sent, [["send", "t2", "--", "--force please"]]);
  assert.equal(d.record(questionKey(asked, "t2", shown)), "sent");
  const blocked = deps({ readCards: async () => [asked], infoOf: () => ({ ...info, status: "blocked" }) });
  assert.equal((await sendAnswer({ card: asked, terminal: "t2", shown, answer: "yes" }, blocked)).sent, false);
  assert.deepEqual(blocked.sent, []);
});
