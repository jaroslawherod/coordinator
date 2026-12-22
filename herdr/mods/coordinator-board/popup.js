// The question popup: a second copy of the mod, holding the card as the person clicked it.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, closeOverlay, exec, readTextFile, setShared, shared, terminals, theme } from "herdr";
import { parseBoard, statusOf } from "./model.js";
import { onlyWaiting } from "./waiting.js";
import {
  SOURCE_LABEL, optionsOf, questionKey, questionOf, refusal, screenTail, sendAnswer,
} from "./question.js";

const ANSWERED = "coordinator-board.answered";
const DRAFTS = "coordinator-board.drafts";
const STATE_LABEL = { sending: "Send started, not confirmed.", sent: "Sent.", failed: "Send failed, check the terminal." };

export const answeredState = (key) => shared(ANSWERED)?.[key] ?? null;
const setAnswered = (key, state) => setShared(ANSWERED, { ...shared(ANSWERED), [key]: state });

/** A terminal as it is now. */
export function infoOf(address) {
  const terminal = terminals().find((x) => x.address === address && x.state === "live");
  if (!terminal) return { live: false, status: null, msg: "", since: null, stop: "", asks: "" };
  const agent = agents().find((a) => a.address === address);
  return {
    live: true,
    status: statusOf(terminal, agent?.status),
    // A declared waiter's message only counts its background tasks.
    msg: onlyWaiting(terminal) ? "" : terminal.report?.msg ?? "",
    since: agent?.since ?? null,
    stop: String(terminal.labels?.["inbox.stop"] ?? "").replace(/^!\s*/, ""),
    asks: String(terminal.labels?.["inbox.needs-you"] ?? ""),
  };
}

export class Popup {
  constructor(props, cx) {
    const { card, terminal, file } = props.ask;
    Object.assign(this, { props, card, terminal, file, busy: false, result: null, closed: false });
    this.q = questionOf(card, terminal, infoOf(terminal));
    this.key = questionKey(card, terminal, this.q);
    this.screen = null;
    if (this.q.source === "screen") this.readScreen(cx);
    this.draft = shared(DRAFTS)?.[this.key] ?? "";
    this.input = InputState.new({ placeholder: "Your answer", value: this.draft });
    this.input.on("change", (_e, cx) => {
      this.draft = this.input.value();
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.send(cx));
  }

  // Only reads: `hc read` sends nothing to the terminal.
  readScreen(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("hc", ["read", this.terminal]);
        this.screen = r.code === 0 ? screenTail(r.stdout) : `Cannot read the screen: ${r.stderr.trim()}`;
      } catch (e) {
        this.screen = `Cannot read the screen: ${e?.message ?? e}`;
      }
      cx.notify();
    });
  }

  keepDraft() {
    const drafts = { ...shared(DRAFTS) };
    if (this.draft && answeredState(this.key) !== "sent") drafts[this.key] = this.draft;
    else delete drafts[this.key];
    setShared(DRAFTS, drafts);
  }

  close() {
    this.closed = true;
    this.keepDraft();
  }

  dismiss() {
    this.close();
    closeOverlay(this.props.overlay);
  }

  send(cx) {
    if (this.busy || answeredState(this.key)) return;
    this.busy = true;
    this.result = null;
    cx.notify();
    cx.spawn(async (cx) => {
      this.result = await sendAnswer(
        { card: this.card, terminal: this.terminal, shown: this.q, answer: this.draft },
        {
          exec,
          infoOf,
          record: answeredState,
          setRecord: setAnswered,
          cancelled: () => this.closed,
          readCards: async () => {
            const { board, error } = parseBoard(await readTextFile(this.file));
            if (!board) throw new Error(error);
            return board.cards;
          },
        },
      );
      this.busy = false;
      this.keepDraft();
      cx.notify();
    });
  }

  render(go) {
    const t = theme();
    const info = infoOf(this.terminal);
    const state = answeredState(this.key);
    const why = refusal(this.terminal, info);
    // Without question text there is nothing an answer could be checked against.
    const answerable = !why && !["screen", "none", "inbox"].includes(this.q.source)
      && !!(this.card.question || this.card.blocked);
    const body = this.q.source === "screen" ? this.screen ?? "Reading the screen..." : this.q.text;
    const options = ["card", "message"].includes(this.q.source) ? optionsOf(this.q.text) : [];
    const message = this.result?.message ?? (this.busy ? "Checking, then sending..." : state ? STATE_LABEL[state] : null);
    const button = (id, label, bg, fg) => h_flex().id(id).h(32).px(14).flex_shrink_0().items_center().rounded(8)
      .border(1).border_color(t.input).bg(bg).text_color(fg).cursor_pointer()
      .hover((s) => s.opacity(0.88)).child(label);

    // Everything to read scrolls as one body; the field and buttons stay under it.
    const reading = v_flex().id("body").size_full().gap(10).overflow_y_scrollbar()
      .child(div().flex_shrink_0().text_size(15).font_semibold()
        .child(`${this.card.issue != null ? `#${this.card.issue} ` : ""}${this.card.title ?? "(no title)"}`))
      .child(div().flex_shrink_0().text_size(12).text_color(t.dim)
        .child(`${SOURCE_LABEL[this.q.source]} · ${this.terminal ?? "no terminal"}${info.status ? ` ${info.status}` : ""}`))
      .child(v_flex().id("question").flex_shrink_0().p(10).rounded(8).bg(t.background)
        // One element per line keeps the text plain and its line breaks.
        .children(String(body).split("\n").map((line) => div().flex_shrink_0()
          .text_size(this.q.source === "screen" ? 11 : 13).child(line || " "))))
      .when(answerable && !state && options.length > 0, (el) => el.child(
        v_flex().flex_shrink_0().gap(6).children(options.map((o) => v_flex().id(`option-${o.key}`)
          .flex_shrink_0().px(10).py(6).rounded(6).border(1).border_color(t.input).bg(t.raised).text_size(13)
          .cursor_pointer().hover((s) => s.opacity(0.88))
          .child(`${o.key}: ${o.text}`)
          .on_click((_e, cx) => {
            // Fills the field; only Send or Enter sends.
            this.draft = `Option ${o.key}: ${o.text}`;
            this.input.set_value(this.draft);
            cx.notify();
          })))));

    return v_flex().size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(div().flex_1().min_h(0).child(reading))
      .when(answerable || !!this.draft, (el) => el.child(Input.new(this.input).h(36).flex_shrink_0().px(10).rounded(9)
        .border(1).border_color(t.input).bg(t.background).text_color(t.foreground)))
      .when(!!why, (el) => el.child(div().text_size(12).text_color(t.blocked)
        .child(`Not answered from the board: ${why}.`)))
      .when(!!message, (el) => el.child(div().text_size(12)
        .text_color(this.result?.sent || state === "sent" ? t.done : this.result || state === "failed" ? t.blocked : t.muted)
        .child(message ?? "")))
      .child(h_flex().flex_shrink_0().gap(8).justify_end().text_size(12)
        .child(button("go", "Go to session", t.raised, t.foreground).on_click(() => go(this)))
        .child(button("close", "Close", t.raised, t.foreground).on_click(() => this.dismiss()))
        .when(answerable && !this.busy && !state, (el) => el.child(
          button("send", "Send", t.solid, t.solid_foreground).on_click((e, cx) => {
            // Not a repeat press: a double-click on the card's icon ends on this popup.
            if (e.click_count === 1) this.send(cx);
          }))));
  }
}
