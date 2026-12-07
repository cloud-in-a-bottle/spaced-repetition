import { api } from "../api.js";
import { getMeta, transaction } from "../db.js";
import { formatInterval, h } from "../dom.js";
import { retrievability } from "../fsrs.js";
import { apiOrQueue } from "../offline.js";
import { closeMenu, menuButton, menuItem, openDialog } from "./popup.js";

// The study screen's per-card menu: flag, suspend the card or its whole item, and card info.

export const FLAGS = [
  [1, "Red"],
  [2, "Orange"],
  [3, "Green"],
  [4, "Blue"],
];

export function flagName(flag) {
  return FLAGS.find(([f]) => f === flag)?.[1] ?? null;
}

// Save card changes to this device right away; the server learns of them through apiOrQueue (now or once online).
export async function saveCardsLocally(cards) {
  await transaction(["cards"], "readwrite", (s) => {
    for (const c of cards) s.cards.put(c);
  });
}

export async function setFlag(card, flag) {
  const updated = { ...card, flag };
  await saveCardsLocally([updated]);
  apiOrQueue("PUT", `/cards/${encodeURIComponent(card.id)}/flag`, { flag }).catch((err) => alert(err.message));
  return updated;
}

// cards: the item's cards to change (all of them for "suspend item").
export async function setSuspended(cards, suspended, { wholeItem = false } = {}) {
  const updated = cards.map((c) => ({ ...c, suspended }));
  await saveCardsLocally(updated);
  const request = wholeItem
    ? apiOrQueue("PUT", `/items/${encodeURIComponent(cards[0].item_id)}/suspended`, { suspended })
    : apiOrQueue("PUT", `/cards/${encodeURIComponent(cards[0].id)}/suspended`, { suspended });
  request.catch((err) => alert(err.message));
  return updated;
}

// actions: {flag(n), suspendCard(), suspendItem(), info()}
export function cardMenuButton(card, actions) {
  const button = h("button.link.card-menu-button", { title: "Flag, suspend, card info" }, "more");
  return menuButton(button, `card:${card.id}`, () => [
    h("div.flag-row", { role: "group", "aria-label": "Flag" },
      h("span.muted.small", {}, "Flag"),
      FLAGS.map(([f, name]) =>
        h(`button.flag-swatch.flag-${f}`, {
          title: card.flag === f ? `Remove the ${name.toLowerCase()} flag` : `${name} flag`,
          "aria-pressed": String(card.flag === f),
          onclick: () => { closeMenu(); actions.flag(card.flag === f ? 0 : f); },
        })),
    ),
    menuItem("Suspend card", actions.suspendCard, { hint: "@" }),
    menuItem("Suspend item (all its cards)", actions.suspendItem, { hint: "!" }),
    menuItem("Card info", actions.info, { hint: "i" }),
  ]);
}

const STATE_LABELS = { new: "New", learning: "Learn", review: "Review", relearning: "Relearn" };
const RATING_LABELS = { 1: "Again", 2: "Hard", 3: "Good", 4: "Easy" };

function when(ms) {
  return new Date(ms).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function day(ms) {
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export async function cardInfoDialog(card, deckName) {
  const settings = await getMeta("settings");
  const now = Date.now();
  const body = h("div.card-info", {}, h("p.muted", {}, "Loading history…"));
  const dialog = openDialog(
    h("div.card-info-head", {}, h("h2", {}, "Card info"),
      h("button.link", { onclick: () => dialog.close(), "aria-label": "Close" }, "Close")),
    body,
  );
  let info = null;
  let note = null;
  try {
    info = await api("GET", `/cards/${encodeURIComponent(card.id)}/info`);
  } catch (err) {
    note = navigator.onLine ? `Couldn't load the review history: ${err.message}` : "The review history needs a connection.";
  }
  const reviews = info?.reviews ?? [];
  const totalMs = reviews.reduce((t, r) => t + Math.min(r.duration_ms ?? 0, 60_000), 0);
  const interval = card.state === "review" && card.last_review !== null ? card.due - card.last_review : null;
  const rows = [
    ["Added", day(card.created_at)],
    reviews.length ? ["First review", day(reviews.at(-1).reviewed_at)] : null,
    card.last_review !== null ? ["Latest review", day(card.last_review)] : null,
    card.state !== "new" ? ["Due", card.suspended ? `${day(card.due)} (suspended)` : day(card.due)] : null,
    interval !== null ? ["Interval", formatInterval(interval)] : null,
    card.stability !== null ? ["Stability", formatInterval(card.stability * 86_400_000)] : null,
    card.difficulty !== null ? ["Difficulty", `${Math.round(((card.difficulty - 1) / 9) * 100)}%`] : null,
    card.state === "review" ? ["Retrievability", `${Math.round(100 * retrievability(card, now, settings))}%`] : null,
    ["Reviews", String(card.reps)],
    ["Lapses", String(card.lapses)],
    reviews.length ? ["Average time", `${(totalMs / 1000 / reviews.length).toFixed(1)}s`] : null,
    reviews.length ? ["Total time", `${Math.round(totalMs / 1000)}s`] : null,
    ["Card type", card.template_name],
    ["Deck", deckName ?? "—"],
    card.flag ? ["Flag", flagName(card.flag)] : null,
  ];
  body.replaceChildren(...[
    h("dl.viz-summary", {}, rows.filter(Boolean).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
    h("p.small", {}, h("a", { href: `#/items/${card.item_id}`, onclick: () => dialog.close() }, "Edit the item")),
    note ? h("p.muted", {}, note) : null,
    reviews.length
      ? h("div.card-info-log", {},
          h("table.viz-table", {},
            h("thead", {}, h("tr", {}, ["Date", "Type", "Rating", "Interval", "Stability", "Time"].map((c) => h("th", {}, c)))),
            h("tbody", {}, reviews.map((r) =>
              h("tr", {},
                h("td", {}, when(r.reviewed_at)),
                h("td", {}, STATE_LABELS[r.state] ?? r.state),
                h(`td.rating-${r.rating}`, {}, RATING_LABELS[r.rating]),
                h("td.num", {}, formatInterval(r.interval_ms)),
                h("td.num", {}, r.stability !== null ? formatInterval(r.stability * 86_400_000) : ""),
                h("td.num", {}, r.duration_ms !== null ? `${Math.round(Math.min(r.duration_ms, 60_000) / 1000)}s` : ""))))))
      : info ? h("p.muted", {}, "Not reviewed yet.") : null,
  ].filter(Boolean));
}
