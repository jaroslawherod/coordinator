// Turns the board file's text into what main.js draws. No Herdr imports.
import { waitingAsIdle } from "./waiting.js";

export const PHASES = ["todo", "plan", "implement", "ci", "review", "ship", "done"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** { board } when the text is usable, else { error }. null text: no file. */
export function parseBoard(text) {
  if (text === null) return { error: "No board yet: coordinator-board.json does not exist." };
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { error: `coordinator-board.json is not valid JSON: ${e.message}` };
  }
  if (!isObject(data) || !Array.isArray(data.cards)) {
    return { error: 'coordinator-board.json is invalid: it needs a "cards" list.' };
  }
  const cards = data.cards.filter(isObject);
  return {
    board: {
      repo: typeof data.repo === "string" ? data.repo : null,
      updated: typeof data.updated === "string" ? data.updated : null,
      limits: isObject(data.limits) ? data.limits : {},
      cards,
      // Cards that would otherwise vanish: not an object, or in no column.
      skipped: data.cards.length - cards.filter((c) => PHASES.includes(c.phase)).length,
    },
  };
}

/** The PR's web address and label; `pr` may be a URL or a number. */
export function prLink(card) {
  const pr = card.pr;
  if (typeof pr === "string" && /^https?:\/\//.test(pr)) {
    const n = pr.match(/\/pull\/(\d+)/);
    return { url: pr, label: n ? `PR #${n[1]}` : "PR" };
  }
  const number = String(pr ?? "").replace(/^#/, "");
  if (!/^\d+$/.test(number)) return pr ? { url: null, label: `PR ${pr}` } : null;
  const repo = typeof card.url === "string" ? card.url.match(/^(https:\/\/github\.com\/[^/]+\/[^/]+)\//) : null;
  return { url: repo ? `${repo[1]}/pull/${number}` : null, label: `PR #${number}` };
}

const URGENCY = { blocked: 4, done: 3, working: 2, idle: 1 };

/** The most urgent of the statuses (blocked > done > working > idle), or null. */
export function urgent(statuses) {
  return statuses.reduce((a, b) => ((URGENCY[b] ?? 0) > (URGENCY[a] ?? 0) ? b : a), null);
}

// A label holds an address local to its terminal's machine; `address` is qualified with that machine.
function onMachineOf(raw, address) {
  if (typeof raw !== "string" || !raw) return null;
  if (raw.includes("/") || !address.includes("/")) return raw;
  return `${address.split("/")[0]}/${raw}`;
}

const parentOf = (x) => onMachineOf(x.labels?.["fleet.parent"], x.address) ?? x.parent ?? null;

/** A delegate or other sub-agent, not a coordinator: its news goes to its parent first. */
export const isDelegate = (terminal) => !!terminal && terminal.labels?.["fleet.role"] !== "coordinator"
  && !!(parentOf(terminal) || terminal.labels?.["fleet.domain"]);

/** Every live terminal started by `address`, and by those in turn. */
export function helpersOf(address, live) {
  const found = [];
  const seen = new Set([address]);
  for (const parent of seen) {
    for (const x of live) {
      if (parentOf(x) === parent && !seen.has(x.address)) {
        seen.add(x.address);
        found.push(x);
      }
    }
  }
  return found;
}

/**
 * A terminal's status as the Coordinator sidebar counts it: a declared waiter is idle, an error is
 * blocked, and a delegate's "done" is idle because its coordinator reports the news.
 */
export function statusOf(terminal, listed) {
  const status = waitingAsIdle(listed ?? terminal?.status ?? null, terminal);
  if (status === "error") return "blocked";
  return status === "done" && isDelegate(terminal) ? "idle" : status;
}

/** A card's agent, from the live terminals. `statuses`: address -> agent status. */
export function cardAgent(card, live, statuses) {
  const address = typeof card.terminal === "string" && card.terminal ? card.terminal : null;
  const terminal = address ? live.find((x) => x.address === address) : null;
  const helpers = terminal
    ? helpersOf(address, live).map((x) => ({ address: x.address, status: statusOf(x, statuses.get(x.address)) }))
    : [];
  return {
    address,
    live: !!terminal,
    status: terminal ? statusOf(terminal, statuses.get(address)) : null,
    // What the inbox plugin reports: a count of open asks, and why a session stopped.
    asks: String(terminal?.labels?.["inbox.needs-you"] ?? ""),
    stop: String(terminal?.labels?.["inbox.stop"] ?? "").replace(/^!\s*/, ""),
    helpers,
    // A terminal the card names that is gone, in a phase where one should run.
    lost: !!address && !terminal && !["todo", "done"].includes(card.phase),
  };
}

/** Why a card waits on the person, or null. */
export function needsYou(card, agent) {
  if (card.blocked) return String(card.blocked);
  if (agent.stop) return agent.stop;
  if (agent.status === "blocked") return "agent is asking";
  if (agent.helpers.some((h) => h.status === "blocked")) return "a helper is asking";
  if (agent.lost) return `${agent.address} is not running`;
  if (typeof card.question === "string" && card.question.trim()) return "has a question";
  if (agent.asks) return `in its inbox: ${agent.asks}`;
  if (agent.status === "done" && card.phase !== "done") return "finished, not looked at";
  return null;
}

/** "5m", "3h", "2d" since an ISO time, or null. */
export function age(iso, now) {
  const then = typeof iso === "string" ? Date.parse(iso) : NaN;
  if (Number.isNaN(then)) return null;
  const minutes = Math.max(0, Math.floor((now - then) / 60000));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

/**
 * How to show a card's agent: { command } to run with { terminal: address }, else { why }.
 * A terminal without a pane (a sub-agent) is peeked at, as the Coordinator sidebar does.
 */
export function goTo(address, terminals, panes) {
  if (!address) return { why: "This card has no agent terminal yet." };
  if (!terminals.some((x) => x.address === address && x.state === "live")) {
    return { why: `${address} is not running, so there is no session to show.` };
  }
  return { command: panes.some((p) => p.terminal === address) ? "pane.focus" : "terminal.peek" };
}
