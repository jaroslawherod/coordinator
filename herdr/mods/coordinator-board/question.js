// What a card's agent is asking, and the one send that answers it. No Herdr imports, so node can
// test it. sendAnswer() is called from the question popup's Send button and its field's Enter,
// and from nowhere else.
export const SCREEN_LINES = 30;
export const SOURCE_LABEL = {
  card: "Question from the coordinator",
  message: "Agent's status message",
  stop: "Why the session stopped",
  inbox: "Asks in the session's inbox",
  screen: "Screen text",
  blocked: "Card says it is blocked (no question text)",
  none: "No question text",
};

const clean = (v) => (typeof v === "string" ? v.trim() : "");

/** The terminal whose question a card forwards, or null when nobody is asking. */
export function asking(card, agent) {
  if (clean(card.question) || card.blocked || agent.status === "blocked" || agent.stop || agent.asks) {
    return { terminal: agent.address };
  }
  const helper = agent.helpers.find((h) => h.status === "blocked");
  return helper ? { terminal: helper.address } : null;
}

/**
 * The question to show: { source, text, since }. `info`: the terminal read now
 * ({ status, msg, since, stop, asks }). "screen" has no text yet; the popup reads it.
 */
export function questionOf(card, terminal, info) {
  const own = terminal === card.terminal;
  if (own && clean(card.question)) return { source: "card", text: clean(card.question), since: null };
  if (clean(info.stop)) return { source: "stop", text: clean(info.stop), since: null };
  // A working agent's message is its progress, not a question.
  if (info.status !== "working" && clean(info.msg)) {
    return { source: "message", text: clean(info.msg), since: info.since ?? null };
  }
  if (info.status === "blocked") return { source: "screen", text: "", since: null };
  if (own && card.blocked) return { source: "blocked", text: String(card.blocked), since: null };
  if (clean(info.asks)) {
    return { source: "inbox", text: `${clean(info.asks)}. Answer in the inbox, or go to the session.`, since: null };
  }
  return { source: "none", text: "", since: null };
}

/** The last lines of `hc read`, without the blank tail. */
export function screenTail(text) {
  return String(text).replace(/\s+$/, "").split("\n").slice(-SCREEN_LINES).join("\n");
}

/** The choices a question lists as "(1) ... (2) ..." or as numbered lines, else []. */
export function optionsOf(text) {
  const body = String(text).split(/\n\s*Recommendation\b/i)[0];
  for (const marker of [/(?:^|\s)\(([1-9]|[a-f])\)\s+/g, /(?:^|\n)\s*([1-9]|[a-f])[.)]\s+/g]) {
    const found = [...body.matchAll(marker)];
    const first = found[0]?.[1];
    if (found.length < 2 || (first !== "1" && first !== "a")) continue;
    if (!found.every((m, i) => m[1].charCodeAt(0) === first.charCodeAt(0) + i)) continue;
    return found.map((m, i) => ({
      key: m[1],
      text: body.slice(m.index + m[0].length, found[i + 1]?.index ?? body.length).replace(/\s+/g, " ").trim(),
    }));
  }
  return [];
}

/** Why this terminal cannot be answered from the board, or null. */
export function refusal(address, info) {
  if (typeof address !== "string" || !/^([\w.][\w.-]*\/)?t\d+$/.test(address)) return "the card has no agent terminal";
  if (!info.live) return `${address} is not running`;
  if (!info.status) return `${address} is not an agent`;
  if (info.status === "blocked") return `${address} is at a permission or question prompt; answer it in the session`;
  if (!["idle", "done", "working"].includes(info.status)) return `${address} is ${info.status}`;
  return null;
}

/** One send per question. */
export const questionKey = (card, terminal, q) =>
  JSON.stringify([terminal, card.issue ?? null, q.source, q.text, q.since]);

/**
 * Re-reads the card and the agent, then `hc send <terminal> -- <text>`.
 * readCards(): the board's cards now. infoOf(address): read now. record(key) / setRecord(key, state):
 * "sending" | "sent" | "failed". cancelled(): the popup is gone.
 * Resolves with { sent: boolean, message }.
 */
export async function sendAnswer({ card, terminal, shown, answer }, deps) {
  const { exec, readCards, infoOf, record, setRecord, cancelled } = deps;
  const no = (why) => ({ sent: false, message: `Nothing sent: ${why}.` });
  const text = String(answer).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  if (!text) return no("the answer is empty");
  const key = questionKey(card, terminal, shown);
  const used = () => no("an answer to this question was already sent or started");
  if (record(key)) return used();

  let cards;
  try {
    cards = await readCards();
  } catch (e) {
    return no(`cannot re-read the board: ${e?.message ?? e}`);
  }

  // Everything from here to the send runs without a pause, so two popups cannot both pass.
  if (cancelled()) return no("cancelled");
  const same = cards.filter((c) => c.terminal === card.terminal && c.issue === card.issue);
  if (same.length !== 1) return no("the card changed or is gone");
  const info = infoOf(terminal);
  const why = refusal(terminal, info);
  if (why) return no(why);
  const now = questionOf(same[0], terminal, info);
  const stillAsked = !!(clean(same[0].question) || same[0].blocked);
  if (!stillAsked || questionKey(same[0], terminal, now) !== key) return no("the question changed; close this and open it again");
  if (record(key)) return used();
  setRecord(key, "sending");

  // A failed send may still have arrived, so it is never repeated from here.
  const unsure = (detail) => {
    setRecord(key, "failed");
    return {
      sent: false,
      message: `hc send failed: ${detail}. It may or may not have arrived. Look at ${terminal}; the board will not send again.`,
    };
  };
  try {
    // hc refuses a blocked terminal and waits up to 60 s for a person's unfinished draft.
    // "--" keeps an answer that starts with "-" from being read as a flag such as --force.
    const r = await exec("hc", ["send", terminal, "--", text], { timeout: 90000 });
    if (r.code !== 0) return unsure(r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`);
  } catch (e) {
    return unsure(e?.message ?? String(e));
  }
  setRecord(key, "sent");
  return { sent: true, message: "Sent." };
}
