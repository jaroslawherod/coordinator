// Turns the board file's text into what main.js draws. No Herdr imports.
export const PHASES = ["todo", "plan", "implement", "ci", "review", "ship", "done"];

// REVIEW/SHIP is one column; cards say "review" or "ship".
export const COLUMNS = [
  { id: "todo", title: "TODO", phases: ["todo"] },
  { id: "plan", title: "PLAN", phases: ["plan"] },
  { id: "implement", title: "IMPLEMENT", phases: ["implement"] },
  { id: "ci", title: "CI", phases: ["ci"] },
  { id: "review", title: "REVIEW/SHIP", phases: ["review", "ship"] },
  { id: "done", title: "DONE", phases: ["done"] },
];

/** Used where the board file sets no limit. TODO and DONE have none. */
export const DEFAULT_LIMITS = { plan: 3, implement: 2, ci: 6, review: 10 };
export const MAX_BOUNCES = 3;
export const REVIEW_REMINDER_HOURS = 24;

/** Paused for its dependency: stays in its column and holds no slot. */
export const holdsSlot = (card) => card.paused !== "dependency";

/** A column's header: slots held, limit, "full" or "over" (else null), and the paused cards. */
export function slots(column, cards, limits) {
  const own = cards.filter((c) => column.phases.includes(c.phase));
  const count = own.filter(holdsSlot).length;
  const set = limits[column.id] ?? DEFAULT_LIMITS[column.id];
  const limit = typeof set === "number" ? set : null;
  const mark = limit === null || count < limit ? null : count > limit ? "over" : "full";
  // The file may limit "ship" on its own, inside REVIEW/SHIP.
  const ship = column.id === "review" && typeof limits.ship === "number"
    ? { count: own.filter((c) => c.phase === "ship" && holdsSlot(c)).length, limit: limits.ship } : null;
  return { count, limit, mark, paused: own.length - count, ship };
}

/** The short marks a card carries, besides BLOCKED. */
export function marks(card) {
  const found = [];
  if (card.phase === "ship") found.push("shipping");
  if (card.phase === "done" && typeof card.outcome === "string" && card.outcome) found.push(card.outcome);
  if (card.fast) found.push("fast path");
  if (card.bounces > 0) found.push(`bounce ${card.bounces}/${MAX_BOUNCES}`);
  if (card.returning) found.push("returning");
  if (card.paused) found.push(`paused for ${card.paused === "dependency" ? "a dependency" : "a slot"}`);
  if (card.waits) found.push(`waits for ${card.waits}`);
  return found;
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Control and format characters can reorder or hide text on screen.
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu;
export const visibleText = (v) => String(v).replace(HIDDEN, "");

// Agents write the file: keep plain values only, so one bad card cannot break the board.
function plainCard(card) {
  return Object.fromEntries(Object.entries(card).map(([key, v]) => {
    if (typeof v === "string") return [key, visibleText(v)];
    if (key === "progress" && isObject(v)) return [key, { done: Number(v.done), total: Number(v.total) }];
    return [key, v === null || ["number", "boolean"].includes(typeof v) ? v : undefined];
  }));
}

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
  const cards = data.cards.filter(isObject).map(plainCard);
  return {
    board: {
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

/** Every live terminal started by `address`, and by those in turn. */
export function helpersOf(address, live) {
  const found = [];
  const seen = new Set([address]);
  for (const parent of seen) {
    for (const x of live) {
      if (x.parent === parent && !seen.has(x.address)) {
        seen.add(x.address);
        found.push(x);
      }
    }
  }
  return found;
}

/** A card's agent, from the live terminals. `statuses`: address -> agent status. */
export function cardAgent(card, live, statuses) {
  const address = typeof card.terminal === "string" && card.terminal ? card.terminal : null;
  const terminal = address ? live.find((x) => x.address === address) : null;
  const status = terminal ? statuses.get(address) ?? terminal.status ?? null : null;
  const helpers = terminal
    ? helpersOf(address, live).map((x) => ({ address: x.address, status: statuses.get(x.address) ?? x.status ?? null }))
    : [];
  return {
    address,
    live: !!terminal,
    status,
    helpers,
    // A terminal the card names that is gone, in a phase where one should run.
    lost: !!address && !terminal && !["todo", "done"].includes(card.phase),
  };
}

/** Why a card waits on the person, or null. */
export function needsYou(card, agent, now = Date.now()) {
  if (card.blocked) return String(card.blocked);
  if (agent.status === "blocked") return "agent is asking";
  if (agent.helpers.some((h) => h.status === "blocked")) return "a helper is asking";
  if (agent.lost) return `${agent.address} is not running`;
  if (typeof card.question === "string" && card.question.trim()) return "has a question";
  if (card.bounces >= MAX_BOUNCES && card.phase !== "done") return `${card.bounces} failed CI returns`;
  if (agent.status === "done" && card.phase !== "done") return "finished, not looked at";
  // Time paused for a dependency does not count.
  if (card.phase === "review" && holdsSlot(card) && now - Date.parse(card.since) >= REVIEW_REMINDER_HOURS * 3600000) {
    return `in review for ${age(card.since, now)}`;
  }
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
 * agent.focus does nothing for a terminal without a pane (a sub-agent); terminal.keep
 * gives it a tab and shows it.
 */
export function goTo(address, terminals, panes) {
  if (!address) return { why: "This card has no agent terminal yet." };
  if (!terminals.some((x) => x.address === address && x.state === "live")) {
    return { why: `${address} is not running, so there is no session to show.` };
  }
  return { command: panes.some((p) => p.terminal === address) ? "agent.focus" : "terminal.keep" };
}
