import test from "node:test";
import assert from "node:assert/strict";
import { COLUMNS, PHASES, cardAgent, marks, needsYou, parseBoard, slots } from "../herdr/mods/coordinator-board/model.js";
import { approval, approve, checksOf, remoteRepo, repoOf } from "../herdr/mods/coordinator-board/approve.js";

const column = (id) => COLUMNS.find((c) => c.id === id);
const idle = { address: null, live: false, status: null, helpers: [], lost: false };

test("every phase has exactly one column, review and ship sharing one", () => {
  assert.deepEqual(COLUMNS.flatMap((c) => c.phases), PHASES);
  assert.deepEqual(column("review").phases, ["review", "ship"]);
});

test("a column without a limit in the file takes the default; todo and done have none", () => {
  const cards = [{ phase: "implement" }, { phase: "implement" }];
  assert.deepEqual(slots(column("implement"), cards, {}), { count: 2, limit: 2, mark: "full", paused: 0, ship: null });
  assert.equal(slots(column("implement"), cards, { implement: 1 }).mark, "over");
  assert.equal(slots(column("plan"), [], {}).limit, 3);
  assert.equal(slots(column("ci"), [], {}).limit, 6);
  assert.equal(slots(column("review"), [], {}).limit, 10);
  assert.equal(slots(column("todo"), [{ phase: "todo" }], {}).limit, null);
  assert.equal(slots(column("done"), [{ phase: "done" }], {}).mark, null);
});

test("a card paused for its dependency holds no slot; one paused for a slot does", () => {
  const cards = [{ phase: "ci", paused: "dependency" }, { phase: "ci", paused: "slot" }];
  const s = slots(column("ci"), cards, {});
  assert.equal(s.count, 1);
  assert.equal(s.paused, 1);
});

test("REVIEW/SHIP counts both phases and shows the file's ship limit", () => {
  const s = slots(column("review"), [{ phase: "review" }, { phase: "ship" }], { ship: 2 });
  assert.equal(s.count, 2);
  assert.deepEqual(s.ship, { count: 1, limit: 2 });
});

test("marks say what a card waits for and how often it came back", () => {
  assert.deepEqual(marks({ phase: "implement", bounces: 1, returning: true, fast: true }), ["fast path", "bounce 1/3", "returning"]);
  assert.deepEqual(marks({ phase: "ci", paused: "dependency", waits: "#12" }), ["paused for a dependency", "waits for #12"]);
  assert.deepEqual(marks({ phase: "done", outcome: "rejected" }), ["rejected"]);
  assert.deepEqual(marks({ phase: "todo", bounces: 0 }), []);
});

test("the third failed return and a day in review need the person", () => {
  const now = Date.parse("2026-01-03T00:00:00Z");
  const old = "2026-01-01T00:00:00Z";
  assert.equal(needsYou({ phase: "implement", bounces: 3 }, idle, now), "3 failed CI returns");
  assert.equal(needsYou({ phase: "review", since: old }, idle, now), "in review for 2d");
  assert.equal(needsYou({ phase: "review", since: old, paused: "dependency" }, idle, now), null);
  assert.equal(needsYou({ phase: "review", since: "2026-01-02T23:00:00Z" }, idle, now), null);
  assert.equal(needsYou({ phase: "ci", since: old }, idle, now), null);
});

test("a board file that is missing or broken says so", () => {
  assert.match(parseBoard(null).error, /does not exist/);
  assert.match(parseBoard("{").error, /not valid JSON/);
  assert.match(parseBoard("{}").error, /cards/);
  assert.equal(parseBoard('{"cards":[{"phase":"nope"}]}').board.skipped, 1);
});

test("a named terminal that is gone is lost", () => {
  assert.equal(cardAgent({ phase: "implement", terminal: "t1" }, [], new Map()).lost, true);
});

const card = {
  phase: "review", pr: 7, head: "a".repeat(40), terminal: "t9",
  url: "https://github.com/owner/repo/issues/3",
};

function deps(pull, status = "idle", { remote = "git@github.com:owner/repo.git", cards = [card] } = {}) {
  const sent = [];
  const records = {};
  return {
    sent,
    deps: {
      exec: async (cmd, args) => {
        sent.push([cmd, ...args]);
        return { code: 0, stdout: cmd === "gh" ? JSON.stringify(pull) : cmd === "git" ? remote : "", stderr: "" };
      },
      agentOf: () => ({ live: true, status }),
      folderOf: () => ({ cwd: "/w", on: null }),
      readCards: async () => cards,
      record: (key) => records[key],
      setRecord: (key, state) => { records[key] = state; },
      cancelled: () => false,
    },
  };
}

test("approve checks the PR in the card's own repo, then sends once", async () => {
  const { sent, deps: d } = deps({ state: "OPEN", headRefOid: card.head });
  assert.equal((await approve(card, d)).sent, true);
  assert.deepEqual(sent[0], ["git", "remote", "get-url", "origin"]);
  assert.deepEqual(sent[1].slice(0, 6), ["gh", "pr", "view", "7", "--repo", "owner/repo"]);
  assert.deepEqual(sent[2], ["hc", "send", "t9", "approve #7"]);
  assert.equal((await approve(card, d)).sent, false);
  assert.equal(sent.length, 3);
});

test("approve sends nothing for a moved head, a busy worker or a card without a repo", async () => {
  for (const [c, pull, status] of [
    [card, { state: "OPEN", headRefOid: "b".repeat(40) }, "idle"],
    [card, { state: "OPEN", headRefOid: card.head }, "working"],
    [{ ...card, url: undefined }, { state: "OPEN", headRefOid: card.head }, "idle"],
  ]) {
    const { sent, deps: d } = deps(pull, status);
    assert.equal((await approve(c, d)).sent, false);
    assert.equal(sent.filter(([cmd]) => cmd === "hc").length, 0);
  }
});

test("only a review card with a PR, full head and terminal asks for approval", () => {
  assert.equal(approval({ ...card, phase: "ship" }), null);
  assert.equal(approval({ ...card, head: "abc" }), null);
  assert.equal(repoOf({ url: "https://example.com/a/b/" }), null);
});

test("approve sends nothing to another repo's worker, on failed checks or for a changed card", async () => {
  const open = { state: "OPEN", headRefOid: card.head };
  for (const [pull, options] of [
    [open, { remote: "git@github.com:owner/other.git" }],
    [{ ...open, statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }] }, {}],
    [open, { cards: [{ ...card, phase: "ci" }] }],
    [open, { cards: [{ ...card, blocked: "wait" }] }],
    [open, { cards: [] }],
  ]) {
    const { sent, deps: d } = deps(pull, "idle", options);
    assert.equal((await approve(card, d)).sent, false);
    assert.equal(sent.filter(([cmd]) => cmd === "hc").length, 0);
  }
});

test("remotes and checks are read as GitHub writes them", () => {
  for (const url of ["git@github.com:o/r.git", "https://github.com/o/r", "ssh://git@github.com/o/r.git\n"]) {
    assert.equal(remoteRepo(url), "o/r");
  }
  assert.equal(remoteRepo("https://evil.example/github.com/o/r"), null);
  assert.equal(checksOf([]), "none");
  assert.equal(checksOf([{ state: "PENDING" }]), "running");
  assert.equal(checksOf([{ status: "COMPLETED", conclusion: "SKIPPED" }, { state: "SUCCESS" }]), "pass");
});

test("card text loses hidden characters and values that are not plain", () => {
  const [read] = parseBoard(JSON.stringify({ cards: [{ phase: "todo", title: "a\u202eb", note: { toString: 1 }, question: "x\ny" }] })).board.cards;
  assert.equal(read.title, "ab");
  assert.equal(read.note, undefined);
  assert.equal(read.question, "x\ny");
});
