// The coordinator's kanban board; herdr/BOARD.md has the file format and the flow rules. Reads coordinator-board.json, never writes it, starts nothing.
// It sends two things, both only on the person's click: "approve #<pr>" to a worker (Approve in the
// dialog), and the answer they typed (Send or Enter in the question popup).
// Ideas, written anew here (no code copied): the "needs you" list and CI marks from jpe0824's
// kanbandrawer; time in phase, pulsing marks and folded old cards from sokactomas/herdr-kanban;
// lost workers from jonathan-fielding/herdr-project-coordinator; the most urgent status from
// jpe0824 and dougcunha's kanban-app.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  agents, appHome, closeOverlay, exec, focused, notify, openOverlay, panes, props, readTextFile, run, setShared,
  settings, shared, terminals, theme, window,
} from "herdr";
import { approval, approve, lookUp, repoOf, sentKey } from "./approve.js";
import { Popup, answeredState, infoOf } from "./popup.js";
import { asking, questionKey, questionOf } from "./question.js";
import { COLUMNS, PHASES, age, cardAgent, goTo, marks, needsYou, parseBoard, prLink, slots, urgent } from "./model.js";

const NAME = "coordinator-board";
const POLL_MS = 3000;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const CI = { pass: "done", fail: "blocked", running: "working" };
const SENT = "coordinator-board.sent";
const SENT_LABEL = { sending: "send started, not confirmed", sent: "sent", failed: "send failed, check the terminal" };

const sentState = (key) => shared(SENT)?.[key] ?? null;
const setSentState = (key, state) => setShared(SENT, { ...shared(SENT), [key]: state });

function agentNow(address) {
  const terminal = terminals().find((x) => x.address === address && x.state === "live");
  const status = agents().find((a) => a.address === address)?.status ?? terminal?.status ?? null;
  return { live: !!terminal, status: terminal ? status : null };
}

// Where the worker runs: its folder, and its machine when not this one.
function folderOf(address) {
  const cwd = terminals().find((x) => x.address === address && x.state === "live")?.cwd ?? null;
  const on = address.includes("/") ? address.slice(0, address.indexOf("/")) : null;
  return { cwd, on, branch: panes().find((p) => p.terminal === address)?.branch ?? null };
}

// The window shows, and so does the tab holding the board.
function visible() {
  if (!window()?.visible) return false;
  if (props()?.overlay) return true;
  const mine = panes().filter((p) => p.mod === NAME);
  return mine.length === 0 || mine.some((p) => p.tab === focused()?.tab);
}

function openUrl(url) {
  const platform = window()?.platform;
  const opener = platform === "macos" ? "open" : platform === "windows" ? "explorer" : "xdg-open";
  exec(opener, [url]).catch((e) => console.log(`${NAME}: cannot open ${url}: ${e}`));
}

export default class CoordinatorBoard extends View {
  init(_props, cx) {
    // The confirm dialog is a second copy of this mod, holding the card as the person clicked it.
    this.confirming = props()?.approve ?? null;
    this.busy = false;
    this.result = null;
    this.closed = false;
    if (props()?.ask) {
      this.popup = new Popup(props(), cx);
      return;
    }
    if (this.confirming) {
      // What the dialog shows comes from GitHub, not from the board file.
      this.pull = null;
      cx.spawn(async (cx) => {
        this.pull = await lookUp(this.confirming, exec);
        cx.notify();
      });
      return;
    }
    // `file`: show another board file, to try the mod out.
    this.file = typeof props()?.file === "string" ? props().file : `${appHome()}/coordinator-board.json`;
    this.showDone = false;
    this.minute = 0;
    this.text = undefined;
    this.state = null;
    this.reading = false;
    this.load(cx);
    cx.timer.every(POLL_MS, (cx) => {
      if (!visible()) return;
      this.load(cx);
      // Ages change by the minute.
      const minute = Math.floor(Date.now() / 60000);
      if (minute !== this.minute) {
        this.minute = minute;
        cx.notify();
      }
    });
  }

  load(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      let text = null;
      let state;
      try {
        text = await readTextFile(this.file);
        state = parseBoard(text);
      } catch (e) {
        text = `error: ${e}`;
        state = { error: `Cannot read coordinator-board.json: ${e}` };
      }
      this.reading = false;
      if (text === this.text) return;
      this.text = text;
      this.state = state;
      cx.notify();
    });
  }

  close() {
    this.closed = true;
    this.popup?.close();
  }

  dismiss() {
    this.closed = true;
    closeOverlay(props().overlay);
  }

  confirm(cx) {
    if (this.busy || this.result) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      this.result = await approve(this.confirming, {
        exec,
        agentOf: agentNow,
        folderOf,
        readCards: async () => {
          const { board, error } = parseBoard(await readTextFile(this.confirming.file));
          if (!board) throw new Error(error);
          return board.cards;
        },
        record: sentState,
        setRecord: setSentState,
        cancelled: () => this.closed,
      });
      this.busy = false;
      cx.notify();
    });
  }

  dialog(t) {
    const card = this.confirming;
    const a = approval(card);
    const repo = repoOf(card);
    const url = a && repo ? `https://github.com/${repo}/pull/${a.pr}` : null;
    const sent = a ? sentState(sentKey(card, a)) : null;
    const pull = this.pull;
    const ci = pull?.checks;
    const worker = a ? folderOf(a.terminal) : {};
    const row = (label, value) => h_flex().gap(8).items_center()
      .child(div().w(48).flex_shrink_0().text_color(t.dim).child(label))
      .child(value);
    const button = (id, label, bg, fg) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border(1).border_color(t.input).bg(bg).text_color(fg).cursor_pointer()
      .hover((s) => s.opacity(0.88)).child(label);
    const message = this.result?.message ?? (this.busy ? "Checking, then sending..."
      : sent ? SENT_LABEL[sent] : pull?.why ? `Cannot approve: ${pull.why}.` : pull ? null : "Reading the PR...");
    // The facts come first; a long title is cut to one line and cannot push them away.
    return v_flex().size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(div().text_size(15).font_semibold().child(`Approve PR #${card.pr}?`))
      .child(v_flex().id("facts").flex_1().min_h(0).gap(6).overflow_y_scroll()
        .child(row("PR", this.link("confirm-pr", `${repo ?? "unknown repo"}#${card.pr}`, url, t.accent, t)))
        .child(row("Head", div().child(String(card.head).slice(0, 8))))
        .child(row("CI", div().text_color(ci && CI[ci] ? t[CI[ci]] : t.muted).child(ci ?? "reading")))
        .child(row("To", div().child(`${card.terminal}${worker.branch ? ` on ${worker.branch}` : ""}`)))
        .child(div().text_size(11).text_color(t.dim).truncate().child(worker.cwd ?? "folder unknown"))
        .child(div().truncate().child(pull?.title ?? ""))
        .when(!!message, (el) => el.child(div()
          .text_color(this.result?.sent || sent === "sent" ? t.done : this.result || pull?.why ? t.blocked : t.muted)
          .child(message ?? ""))))
      .child(h_flex().justify_end().gap(8).text_size(12)
        .child(button("cancel", this.result || sent ? "Close" : "Cancel", t.raised, t.foreground)
          .on_click(() => this.dismiss()))
        .when(!!pull && !pull.why && !this.busy && !this.result && !sent, (el) => el.child(
          // Not a repeat press: a double-click on the card's button ends on this dialog.
          button("approve", "Approve", t.solid, t.solid_foreground).on_click((e, cx) => {
            if (e.click_count === 1) this.confirm(cx);
          }))));
  }

  // The card's button only opens the dialog.
  approveRow(card, key, t) {
    const a = approval(card);
    if (!a) return null;
    const sent = sentState(sentKey(card, a));
    if (sent) {
      return div().text_size(12).text_color(sent === "sent" ? t.done : t.blocked).child(SENT_LABEL[sent]);
    }
    return h_flex().child(h_flex().id(`approve-${key}`).px(10).py(3).rounded(6).bg(t.solid)
      .text_size(12).text_color(t.solid_foreground).cursor_pointer().hover((s) => s.opacity(0.88))
      .child("Approve")
      .on_click((e, cx) => {
        cx.stop_propagation();
        if (e.click_count > 1) return;
        openOverlay({ mod: NAME, kind: "dialog", width: 460, height: 340, props: { approve: { ...card, file: this.file } } });
      }));
  }

  render(_cx) {
    const t = theme();
    if (this.popup) {
      return this.popup.render(({ terminal }) => {
        const board = props().ask.board;
        if (!this.go(terminal) || !board) return;
        closeOverlay(board);
      });
    }
    if (this.confirming) return this.dialog(t);
    // The board's height bounds the question popup: Herdr does not fit a dialog to the window.
    const root = v_flex().id("root").on_size_change((size) => { this.height = size.height / settings().zoom; })
      .size_full().bg(t.surface).text_color(t.foreground).text_size(13);
    if (!this.state?.board) {
      return root.items_center().justify_center().p(24)
        .child(div().text_color(t.muted).child(this.state?.error ?? "Loading the board..."));
    }
    const board = this.state.board;
    const live = terminals().filter((x) => x.state === "live");
    const statuses = new Map(agents().map((a) => [a.address, a.status]));
    const now = Date.now();
    const items = board.cards.filter((c) => PHASES.includes(c.phase)).map((card, i) => {
      const agent = cardAgent(card, live, statuses);
      return { card, key: i, agent, need: needsYou(card, agent, now), target: asking(card, agent) };
    });
    const waiting = items.filter((x) => x.need);
    const since = age(board.updated, now);

    return root
      .child(h_flex().px(12).py(8).gap(10).items_center()
        .child(div().font_semibold().child("Board"))
        .child(div().text_size(11).text_color(t.dim).child(since ? `updated ${since} ago` : ""))
        .when(board.skipped > 0, (el) => el.child(div().text_size(11).text_color(t.blocked)
          .child(`${board.skipped} card(s) not shown: unknown phase or bad entry`))))
      .when(waiting.length > 0, (el) => el.child(this.needsStrip(waiting, t)))
      .when(board.cards.length === 0, (el) => el.child(div().px(12).pb(8).text_color(t.muted)
        .child("The coordinator has queued nothing.")))
      .child(h_flex().id("columns").flex_1().min_h(0).items_stretch().gap(8).px(8).pb(8)
        .overflow_x_scroll()
        .children(COLUMNS.map((column) => this.column(column, board, items, now, t))));
  }

  needsStrip(waiting, t) {
    return h_flex().id("needs").flex_shrink_0().gap(6).px(8).pb(8).items_center().overflow_x_scroll()
      .child(div().flex_shrink_0().px(4).font_semibold().text_color(t.blocked).child(`Needs you ${waiting.length}`))
      .children(waiting.map(({ card, key, agent, need, target }) => this.clickable(
        h_flex().id(`need-${key}`).flex_shrink_0().gap(6).px(8).py(4).rounded(6).items_center()
          .bg(t.background).border(1).border_color(t.blocked).text_size(12)
          .when(!!target, (el) => el.child(this.askMark(card, `need-ask-${key}`, target, t)))
          .child(div().text_color(t.dim).child(`#${card.issue ?? "?"}`))
          .child(div().max_w(260).truncate().child(need)),
        agent, t)));
  }

  // Double-click: go to the agent's session. Right click: peek at it and stay on the board.
  // A single click does nothing.
  clickable(el, agent, t) {
    const terminal = agent.address;
    el = el.on_click((e) => {
      if (e.click_count === 2) this.go(terminal);
    });
    if (!agent.live) return el;
    return el.cursor_pointer().hover((s) => s.bg(t.hover))
      .on_mouse_down("right", () => run("terminal.peek", { terminal }));
  }

  // Reads the terminals and panes at the time of the double-click, not as last drawn.
  go(terminal) {
    const { command, why } = goTo(terminal, terminals(), panes());
    if (!command) {
      notify({ title: "Board", body: why });
      return false;
    }
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
    run(command, { terminal });
    return true;
  }

  // The agent icon of a card that is asking: a marked "?", dimmed once answered. Click: the popup.
  askMark(card, id, target, t) {
    const q = questionOf(card, target.terminal, infoOf(target.terminal));
    const sent = answeredState(questionKey(card, target.terminal, q)) === "sent";
    const color = sent ? t.muted : t.blocked;
    let mark = h_flex().w(16).h(16).flex_shrink_0().items_center().justify_center().rounded(8)
      .border(1).border_color(color).text_size(11).font_semibold()
      .child(sent ? "\u2713" : "?");
    mark = sent ? mark.text_color(color) : mark.bg(color).text_color(t.background);
    return h_flex().id(id).flex_shrink_0().cursor_pointer().hover((s) => s.opacity(0.75)).child(mark)
      .on_click((e, cx) => {
        cx.stop_propagation();
        if (e.click_count > 1) return;
        openOverlay({
          mod: NAME, kind: "dialog", modal: true, width: 560,
          height: Math.max(320, Math.min(520, this.height ?? 520)),
          props: { ask: { card, terminal: target.terminal, file: this.file, board: props()?.overlay ?? null } },
        });
      });
  }

  column(column, board, items, now, t) {
    let cards = items.filter((x) => column.phases.includes(x.card.phase));
    const { count, limit, mark, paused, ship } = slots(column, board.cards, board.limits);
    const color = mark === "over" ? t.blocked : mark === "full" ? t.working : t.muted;
    // DONE starts collapsed, the newest first once opened.
    const done = column.id === "done";
    if (done) {
      const time = (x) => Date.parse(x.card.since) || 0;
      cards = this.showDone ? [...cards].sort((a, b) => time(b) - time(a)) : [];
    }
    const tally = [
      `${count}${limit === null ? "" : `/${limit}`}${mark ? ` ${mark}` : ""}`,
      paused ? `+${paused} paused` : null,
      ship ? `ship ${ship.count}/${ship.limit}` : null,
    ].filter(Boolean).join(" \u00b7 ");
    return v_flex().flex_1().min_w(150).min_h(0).rounded(8).bg(t.chrome)
      .border(1).border_color(mark ? color : t.border)
      .child(h_flex().px(8).py(6).gap(6).items_center().justify_between()
        .child(div().font_semibold().child(column.title))
        .child(div().text_size(12).text_color(color).child(tally)))
      .child(v_flex().id(`cards-${column.id}`).flex_1().min_h(0).gap(6).px(6).pb(6)
        .overflow_y_scroll()
        .children(cards.map((x) => this.card(x, now, t)))
        .when(count + paused === 0, (el) => el.child(div().px(2).text_size(12).text_color(t.dim).child("empty")))
        .when(done && count > 0, (el) => el.child(div().id("done-toggle").flex_shrink_0().px(2).text_size(12)
          .text_color(t.accent).cursor_pointer()
          .child(this.showDone ? "hide" : `show ${count}`)
          .on_click((_e, cx) => {
            this.showDone = !this.showDone;
            cx.notify();
          }))));
  }

  // Working spins, blocked pulses, done is a solid dot, idle a ring.
  statusMark(status, t) {
    if (status === "working") {
      return div().w(10).text_color(t.working).frames(SPINNER, 100);
    }
    const dot = div().w(7).h(7).rounded(4);
    if (status === "idle") return dot.border(1).border_color(t.idle ?? t.dim);
    if (status === "blocked") return dot.bg(t.blocked).loop("opacity", { from: 0.35, to: 1, period: 1400 });
    return dot.bg(t[status] ?? t.unknown);
  }

  // A GitHub link that opens in the browser without also clicking the card.
  link(id, label, url, color, t) {
    const el = div().id(id).child(label);
    if (typeof url !== "string" || !url.startsWith("https://github.com/")) return el.text_color(t.muted);
    return el.text_color(color).cursor_pointer().on_click((e, cx) => {
      cx.stop_propagation();
      if (e.click_count === 1) openUrl(url);
    });
  }

  card({ card, key, agent, need, target }, now, t) {
    const pr = prLink(card);
    const inPhase = age(card.since, now);
    const status = agent.status;
    const progress = card.progress && Number.isFinite(card.progress.done) && Number.isFinite(card.progress.total)
      ? `${card.progress.done}/${card.progress.total}` : null;
    const ci = Object.hasOwn(CI, card.ci) ? card.ci : null;

    let el = v_flex().id(`card-${key}`).flex_shrink_0().p(8).gap(4).rounded(6).bg(t.background)
      .border(1).border_color(need ? t.blocked : t.border)
      .child(h_flex().gap(6).items_center().justify_between().text_size(11)
        .child(h_flex().gap(6).items_center()
          .child(this.link(`issue-${key}`, `#${card.issue ?? "?"}`, card.url, t.dim, t))
          .when(!!inPhase, (row) => row.child(div().text_color(t.dim).child(inPhase))))
        .when(!!target && !agent.live, (row) => row.child(this.askMark(card, `ask-${key}`, target, t)))
        .when(agent.live, (row) => row.child(h_flex().gap(4).items_center()
          .child(target ? this.askMark(card, `ask-${key}`, target, t) : this.statusMark(status, t))
          .child(div().text_color(t[status] ?? t.muted).child(`${status ?? "running"} ${agent.address}`))))
        .when(agent.lost, (row) => row.child(div().text_color(t.blocked).child(`${agent.address} not running`))))
      .child(div().child(String(card.title ?? "(no title)")));

    const tags = marks(card);
    if (tags.length > 0) el = el.child(div().text_size(11).text_color(t.muted).child(tags.join(" \u00b7 ")));
    if (card.note) el = el.child(div().text_size(12).text_color(t.muted).child(String(card.note)));
    if (pr || ci || progress) {
      el = el.child(h_flex().gap(8).items_center().text_size(12)
        .when(!!pr, (row) => row.child(this.link(`pr-${key}`, pr?.label ?? "", pr?.url, t.accent, t)))
        .when(!!ci, (row) => row.child(div().text_color(t[CI[ci]] ?? t.muted).child(`CI ${ci}`)))
        .when(!!progress, (row) => row.child(div().text_color(t.muted).child(`${progress} tasks`))));
    }
    if (agent.helpers.length > 0) {
      const n = agent.helpers.length;
      const worst = urgent(agent.helpers.map((h) => h.status));
      el = el.child(h_flex().gap(4).items_center().text_size(11)
        .child(this.statusMark(worst, t))
        .child(div().text_color(t.muted).child(`${n} helper${n === 1 ? "" : "s"}${worst ? `, ${worst}` : ""}`)));
    }
    if (card.blocked) el = el.child(div().text_size(12).text_color(t.blocked).child(`Blocked: ${card.blocked}`));
    const approveRow = this.approveRow(card, key, t);
    if (approveRow) el = el.child(approveRow);
    return this.clickable(el, agent, t);
  }
}
