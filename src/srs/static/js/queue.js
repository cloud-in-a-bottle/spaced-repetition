import { getAll, getMeta, setMeta } from "./db.js";

// A study day runs from `day_starts_at_hour` local time to the same hour the next day (like anki).
export function studyDay(now, settings) {
  const start = new Date(now);
  start.setHours(settings.day_starts_at_hour, 0, 0, 0);
  if (start.getTime() > now) start.setDate(start.getDate() - 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { key: start.toISOString().slice(0, 10), start: start.getTime(), end: end.getTime() };
}

const LEARN_AHEAD_MS = 20 * 60_000;

// Today's counts, kept per device in meta "day-counts":
//   {day, newUsed, newByDeck: {deckId: n}, revUsed, revByDeck, extra: {deckId: n}, extraUsed: {deckId: n}}
// New cards and reviews (of cards past learning) count against the global daily limits in settings and against their
// deck's own limits, if it has them. `extra` is what "increase today's new card limit" added for a deck (like anki's
// custom study option): spent before the regular allowance, and counted against neither. Review sets are uncounted.
const EMPTY_DAY = { newUsed: 0, newByDeck: {}, revUsed: 0, revByDeck: {}, extra: {}, extraUsed: {} };

async function dayCounts(dayKey) {
  const t = await getMeta("day-counts");
  if (t?.day === dayKey) return t;
  // earlier formats, so an update mid-day doesn't hand out a second day's worth of new cards
  const old = await getMeta("new-today");
  if (old?.day === dayKey) return { ...structuredClone(EMPTY_DAY), day: dayKey, newUsed: old.used, extra: old.extra, extraUsed: old.extraUsed };
  const legacy = (await getMeta("new-introduced")) ?? {};
  return { ...structuredClone(EMPTY_DAY), day: dayKey, newUsed: legacy[dayKey] ?? 0 };
}

const left = (limit, used) => (limit === null || limit === undefined ? Infinity : Math.max(0, limit - used));
const extraLeft = (t, deckId) => Math.max(0, (t.extra[deckId] ?? 0) - (t.extraUsed[deckId] ?? 0));

// How many more new cards / reviews a deck can have today (Infinity: no limit).
function limitsFor(t, settings, deck) {
  if (deck?.ephemeral) return { newLeft: Infinity, revLeft: Infinity };
  const id = deck?.id;
  const regularNew = Math.min(left(settings.new_cards_per_day, t.newUsed), left(deck?.new_cards_per_day, t.newByDeck[id] ?? 0));
  return {
    newLeft: regularNew + extraLeft(t, id),
    revLeft: Math.min(left(settings.maximum_reviews_per_day, t.revUsed), left(deck?.maximum_reviews_per_day, t.revByDeck[id] ?? 0)),
  };
}

async function decksById() {
  return new Map((await getAll("decks")).map((d) => [d.id, d]));
}

// Count an answer against today's limits. Returns what it counted, so an undo can take it back (null: nothing).
export async function noteAnswered(card, now, settings) {
  if (card.state !== "new" && card.state !== "review") return null;
  const deck = (await decksById()).get(card.deck_id);
  if (deck?.ephemeral) return null;
  const { key } = studyDay(now, settings);
  const t = await dayCounts(key);
  const id = card.deck_id;
  let kind;
  if (card.state === "review") {
    kind = "review";
    t.revUsed += 1;
    t.revByDeck[id] = (t.revByDeck[id] ?? 0) + 1;
  } else if (extraLeft(t, id) > 0) {
    kind = "extra";
    t.extraUsed[id] = (t.extraUsed[id] ?? 0) + 1;
  } else {
    kind = "new";
    t.newUsed += 1;
    t.newByDeck[id] = (t.newByDeck[id] ?? 0) + 1;
  }
  await setMeta("day-counts", t);
  return { day: key, deckId: id, kind };
}

export async function unnoteAnswered(token) {
  const t = await getMeta("day-counts");
  if (!token || t?.day !== token.day) return;
  const id = token.deckId;
  const dec = (obj, k) => (obj[k] = Math.max(0, (obj[k] ?? 0) - 1));
  if (token.kind === "review") {
    t.revUsed = Math.max(0, t.revUsed - 1);
    dec(t.revByDeck, id);
  } else if (token.kind === "extra") {
    dec(t.extraUsed, id);
  } else {
    t.newUsed = Math.max(0, t.newUsed - 1);
    dec(t.newByDeck, id);
  }
  await setMeta("day-counts", t);
}

// Let a deck start `count` more new cards today, beyond the daily limits.
export async function increaseNewLimit(deckId, count, now = Date.now()) {
  const settings = await getMeta("settings");
  const { key } = studyDay(now, settings);
  const t = await dayCounts(key);
  t.extra[deckId] = (t.extra[deckId] ?? 0) + count;
  await setMeta("day-counts", t);
}

// For the deck menu: new cards not started yet, how many of them can be started today, and the limits in force.
export async function newCardSummary(deckId, now = Date.now()) {
  const settings = await getMeta("settings");
  const t = await dayCounts(studyDay(now, settings).key);
  const deck = (await decksById()).get(deckId);
  const waiting = (await getAll("cards")).filter((c) => c.deck_id === deckId && c.state === "new" && !c.suspended).length;
  const limit = Math.min(settings.new_cards_per_day, deck?.new_cards_per_day ?? Infinity);
  return { waiting, leftToday: Math.min(waiting, limitsFor(t, settings, deck).newLeft), dailyLimit: limit };
}

// Review sets are for cramming: their new cards ignore the daily limit (and don't use it up), and they stay out of
// "All decks" so they don't flood it.
async function reviewSetIds() {
  return new Set((await getAll("decks")).filter((d) => d.ephemeral).map((d) => d.id));
}

// What to study: a deck (null = all main decks), optionally narrowed to one part of speech.
function matches(card, { deckId = null, pos = null }, reviewSets) {
  const inDeck = deckId === null ? !reviewSets.has(card.deck_id) : card.deck_id === deckId;
  return inDeck && (pos === null || card.pos === pos);
}

export async function isReviewSet(deckId) {
  return (await reviewSetIds()).has(deckId);
}

// Key for a deck's part-of-speech subset in dueCounts.
export function posKey(deckId, pos) {
  return `${deckId}|${pos}`;
}

// Due counts: { [deckId]: {learning, review, new} }, per part of speech under posKey(deckId, pos), and the main-deck
// totals under null.
export async function dueCounts(now) {
  const settings = await getMeta("settings");
  if (!settings) return {};
  const day = studyDay(now, settings);
  const t = await dayCounts(day.key);
  const decks = await decksById();
  const reviewSets = await reviewSetIds();
  const counts = {};
  const bump = (card, kind) => {
    const keys = [card.deck_id];
    if (!reviewSets.has(card.deck_id)) keys.push(null);
    if (card.pos) keys.push(posKey(card.deck_id, card.pos));
    for (const key of keys) {
      counts[key] ??= { learning: 0, review: 0, new: 0 };
      counts[key][kind] += 1;
    }
  };
  const allCards = await getAll("cards");
  const buried = buriedToday(allCards, day);
  for (const card of allCards) {
    const kind = buried(card) ? null : classify(card, now, day);
    if (kind) bump(card, kind);
  }
  // cap each deck (and its parts of speech) by its limits, then the total by the global ones
  let newSum = 0;
  let revSum = 0;
  for (const [key, c] of Object.entries(counts)) {
    if (key === "null") continue;
    const deckId = key.split("|")[0];
    const lim = limitsFor(t, settings, decks.get(deckId));
    c.new = Math.min(c.new, lim.newLeft);
    c.review = Math.min(c.review, lim.revLeft);
    if (!key.includes("|") && !reviewSets.has(deckId)) {
      newSum += c.new;
      revSum += c.review;
    }
  }
  if (counts.null) {
    const extras = Object.keys(t.extra).reduce((n, d) => n + extraLeft(t, d), 0);
    counts.null.new = Math.min(newSum, left(settings.new_cards_per_day, t.newUsed) + extras);
    counts.null.review = Math.min(revSum, left(settings.maximum_reviews_per_day, t.revUsed));
  }
  return counts;
}

// Like anki's "bury siblings": once one card of an item is reviewed today, its other new and review cards wait for
// the next study day, so you don't see "hablar -> to speak" right after "to speak -> hablar". Cards in their
// learning steps aren't buried. Returns a predicate over cards.
function buriedToday(cards, day) {
  const reviewedToday = new Map(); // item id -> ids of its cards reviewed today
  for (const c of cards) {
    if (c.last_review !== null && c.last_review >= day.start) {
      if (!reviewedToday.has(c.item_id)) reviewedToday.set(c.item_id, new Set());
      reviewedToday.get(c.item_id).add(c.id);
    }
  }
  return (card) => {
    if (card.state !== "new" && card.state !== "review") return false;
    const reviewed = reviewedToday.get(card.item_id);
    return reviewed !== undefined && [...reviewed].some((id) => id !== card.id);
  };
}

function classify(card, now, day) {
  if (card.suspended) return null;
  if (card.state === "new") return "new";
  if (card.state === "review") return card.due < day.end ? "review" : null;
  return card.due <= now + LEARN_AHEAD_MS ? "learning" : null;
}

// The next card to show for `filter` ({deckId, pos}; see matches), or null when done for today.
// Order: learning cards that are due, then reviews (most overdue first), then new cards (oldest first). Learning
// cards due within the next 20 minutes are shown early if nothing else is left.
// `cachedCards` lets a caller that keeps them in memory (the study screen) skip reading them all from IndexedDB.
export async function nextCard(filter, now, excludeId = null, cachedCards = null) {
  const settings = await getMeta("settings");
  const day = studyDay(now, settings);
  const reviewSets = await reviewSetIds();
  const allCards = cachedCards ?? (await getAll("cards"));
  const buried = buriedToday(allCards, day);
  const cards = allCards.filter(
    (c) => matches(c, filter, reviewSets) && !c.suspended && c.id !== excludeId && !buried(c),
  );
  const uncapped = filter.deckId !== null && reviewSets.has(filter.deckId);
  const byDue = (a, b) => a.due - b.due;
  const learningNow = cards.filter((c) => (c.state === "learning" || c.state === "relearning") && c.due <= now);
  if (learningNow.length) return learningNow.sort(byDue)[0];
  const t = await dayCounts(day.key);
  const decks = await decksById();
  const limits = new Map();
  const limitOf = (deckId) => {
    if (!limits.has(deckId)) limits.set(deckId, uncapped ? { newLeft: Infinity, revLeft: Infinity } : limitsFor(t, settings, decks.get(deckId)));
    return limits.get(deckId);
  };
  const reviews = cards.filter((c) => c.state === "review" && c.due < day.end && limitOf(c.deck_id).revLeft > 0);
  if (reviews.length) return reviews.sort(byDue)[0];
  // new cards in the order they were added
  const fresh = cards
    .filter((c) => c.state === "new" && limitOf(c.deck_id).newLeft > 0)
    .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
  if (fresh.length) return fresh[0];
  const learningSoon = cards.filter(
    (c) => (c.state === "learning" || c.state === "relearning") && c.due <= now + LEARN_AHEAD_MS,
  );
  return learningSoon.length ? learningSoon.sort(byDue)[0] : null;
}

// The parts of speech in each deck, most cards first: { [deckId]: [pos, ...] }. Suspended cards count, so the list
// doesn't shift as you study.
export async function partsOfSpeech() {
  const tally = {};
  for (const card of await getAll("cards")) {
    if (!card.pos) continue;
    tally[card.deck_id] ??= {};
    tally[card.deck_id][card.pos] = (tally[card.deck_id][card.pos] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(tally).map(([deckId, t]) => [deckId, Object.keys(t).sort((a, b) => t[b] - t[a])]),
  );
}

const POS_LABELS = { proper_noun: "proper nouns", auxiliary: "auxiliaries", other: "other" };

export function posLabel(pos) {
  return POS_LABELS[pos] ?? `${pos}s`;
}
