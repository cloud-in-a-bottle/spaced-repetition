import { api } from "../api.js";
import { formatInterval, h, mount } from "../dom.js";

// Deck stats, after anki's: today, the due forecast, a review calendar, review history, card counts, the spread of
// intervals / difficulty / stability / recall, the time of day you study, and how often you pass. Online only: the
// review log lives on the server.

// Series colors are CSS variables (see .stats in app.css), one per kind of card, the same in every chart.
const SERIES = {
  new: { name: "New", color: "var(--viz-new)" },
  learn: { name: "Learning", color: "var(--viz-learn)" },
  relearn: { name: "Relearning", color: "var(--viz-relearn)" },
  young: { name: "Young", color: "var(--viz-young)" },
  mature: { name: "Mature", color: "var(--viz-mature)" },
  suspended: { name: "Suspended", color: "var(--viz-suspended)" },
};
const ONE = "var(--viz-new)"; // single-series charts

const RANGES = [
  ["1 month", 30],
  ["3 months", 90],
  ["1 year", 365],
];
const RANGE_KEY = "srs:stats-range";

const fmt = (n) => Math.round(n).toLocaleString();
const pct = (x) => `${Math.round(100 * x)}%`;
const minutes = (ms) => (ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
const dayLabel = (offset) => {
  if (offset === 0) return "today";
  if (offset === 1) return "tomorrow";
  if (offset === -1) return "yesterday";
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

function loadRange() {
  try {
    return Number(localStorage.getItem(RANGE_KEY)) || 30;
  } catch {
    return 30;
  }
}

function saveRange(days) {
  try {
    localStorage.setItem(RANGE_KEY, String(days));
  } catch {
    // not remembered
  }
}

// One tooltip, shared by every chart.
let tip = null;
function showTip(e, lines) {
  tip ??= document.body.appendChild(h("div.viz-tip", { role: "status" }));
  tip.replaceChildren(...lines.map((l, i) => h(i ? "div" : "strong", {}, l)));
  tip.hidden = false;
  const x = Math.min(e.clientX + 12, window.innerWidth - tip.offsetWidth - 8);
  const y = e.clientY - tip.offsetHeight - 12;
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${y < 8 ? e.clientY + 16 : y}px`;
}
function hideTip() {
  if (tip) tip.hidden = true;
}
function hoverable(el, lines) {
  el.addEventListener("pointerenter", (e) => showTip(e, lines()));
  el.addEventListener("pointermove", (e) => showTip(e, lines()));
  el.addEventListener("pointerleave", hideTip);
  return el;
}

// Bars: columns = [{label, values: {seriesKey: n}, tip: [lines]}]. Stacked in `keys` order, bottom first.
function barChart(columns, keys, { xLabels = null } = {}) {
  const totals = columns.map((c) => keys.reduce((n, k) => n + (c.values[k] ?? 0), 0));
  const max = Math.max(1, ...totals);
  const bars = columns.map((c, i) =>
    hoverable(
      h(
        "div.viz-col",
        {},
        h(
          "div.viz-stack",
          { style: `height:${(100 * totals[i]) / max}%` },
          keys
            .filter((k) => c.values[k])
            .map((k) => h("div.viz-seg", { style: `flex:${c.values[k]};background:${SERIES[k]?.color ?? k}` })),
        ),
      ),
      () => c.tip,
    ),
  );
  const labels = xLabels ?? [columns[0]?.label, columns[Math.floor(columns.length / 2)]?.label, columns.at(-1)?.label];
  return h(
    "div.viz",
    {},
    h("div.viz-plot", {}, h("span.viz-ymax", {}, fmt(max)), h("div.viz-bars", { style: columns.length > 60 ? "gap:1px" : "" }, bars)),
    h("div.viz-x", {}, labels.map((l) => h("span", {}, l ?? ""))),
  );
}

function legend(keys) {
  return h("div.viz-legend", {}, keys.map((k) => h("span", {}, h("i", { style: `background:${SERIES[k].color}` }), SERIES[k].name)));
}

// Histogram of numbers into `bins` equal buckets over [lo, hi]; values past hi go in the last.
function histogram(values, { lo, hi, bins, label, unit = "cards" }) {
  const width = (hi - lo) / bins;
  const counts = new Array(bins).fill(0);
  for (const v of values) counts[Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / width)))] += 1;
  const cols = counts.map((n, i) => {
    const a = lo + i * width;
    const b = a + width;
    const range = i === bins - 1 && Math.max(...values) > hi ? `${label(a)}+` : `${label(a)}–${label(b)}`;
    return { label: label(a), values: { [ONE]: n }, tip: [range, `${fmt(n)} ${unit} (${values.length ? pct(n / values.length) : "0%"})`] };
  });
  return barChart(cols, [ONE], { xLabels: [label(lo), label((lo + hi) / 2), `${label(hi)}${Math.max(...values, -Infinity) > hi ? "+" : ""}`] });
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const quantile = (xs, q) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const daysLabel = (d) => formatInterval(d * 86_400_000).replace(/^1m$/, "0d");

function section(title, ...body) {
  return h("section.viz-section", {}, h("h2", {}, title), body);
}

function summary(rows) {
  return h("dl.viz-summary", {}, rows.filter(Boolean).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
}

// Group days [from, to] into buckets of `size` days. pick(offset) -> {seriesKey: n}.
function bucketed(from, to, size, pick, describe) {
  const cols = [];
  for (let start = from; start <= to; start += size) {
    const end = Math.min(to, start + size - 1);
    const values = {};
    for (let d = start; d <= end; d++) for (const [k, n] of Object.entries(pick(d))) values[k] = (values[k] ?? 0) + n;
    const when = size === 1 ? dayLabel(start) : `${dayLabel(start)} – ${dayLabel(end)}`;
    cols.push({ label: dayLabel(start), values, tip: [when, ...describe(values)] });
  }
  return cols;
}

function todaySection(t) {
  if (!t.reviews) return section("Today", h("p.muted", {}, "No cards studied today."));
  return section(
    "Today",
    h("p", {}, `Studied ${fmt(t.cards)} cards in ${minutes(t.ms)} today (${(t.ms / 1000 / t.reviews).toFixed(1)}s per answer).`),
    summary([
      ["Again", `${fmt(t.again)} (${pct(1 - t.again / t.reviews)} correct)`],
      ["Learning · relearning · review", `${fmt(t.learn)} · ${fmt(t.relearn)} · ${fmt(t.review)}`],
      t.mature_correct !== null ? ["Correct on mature cards", pct(t.mature_correct)] : null,
    ]),
  );
}

function forecastSection(s, range) {
  const size = range > 30 ? 7 : 1;
  const days = s.forecast.slice(0, range);
  const cols = bucketed(0, range - 1, size, (d) => ({ [ONE]: days[d] ?? 0 }), (v) => [`${fmt(v[ONE] ?? 0)} due`]);
  const total = days.reduce((a, b) => a + b, 0);
  return section(
    "Future due",
    barChart(cols, [ONE]),
    summary([
      ["Total", fmt(total)],
      ["Average", `${(total / range).toFixed(1)} per day`],
      ["Due tomorrow", fmt(s.forecast[1] ?? 0)],
    ]),
  );
}

function calendarSection(s) {
  const byDay = new Map(s.history.map((d) => [d.day, d.learn + d.relearn + d.young + d.mature]));
  const today = new Date();
  // weeks run Sunday..Saturday, columns oldest first, ending with this week
  const first = -364 - today.getDay();
  const max = Math.max(1, ...byDay.values());
  const cells = [];
  for (let d = first; d <= 0; d++) {
    const n = byDay.get(d) ?? 0;
    const level = n === 0 ? 0 : Math.min(4, Math.ceil((4 * n) / max));
    cells.push(hoverable(h(`div.cal-cell.cal-${level}`), () => [dayLabel(d), n ? `${fmt(n)} reviews` : "No reviews"]));
  }
  const studied = [...byDay.values()].filter((n) => n > 0).length;
  let streak = 0;
  for (let d = byDay.get(0) ? 0 : -1; byDay.get(d); d--) streak++;
  return section(
    "Calendar",
    h("div.cal", {}, cells),
    summary([
      ["Days studied", `${studied} of the last 365 (${pct(studied / 365)})`],
      ["Current streak", `${streak} day${streak === 1 ? "" : "s"}`],
    ]),
  );
}

function reviewsSection(s, range, mode) {
  const byDay = new Map(s.history.map((d) => [d.day, d]));
  const keys = ["learn", "relearn", "young", "mature"];
  const size = range > 30 ? 7 : 1;
  const pick = (d) => {
    const a = byDay.get(d);
    if (!a) return {};
    if (mode === "count") return Object.fromEntries(keys.map((k) => [k, a[k]]));
    // time: split the day's minutes in proportion to its answers
    const n = keys.reduce((t, k) => t + a[k], 0) || 1;
    return Object.fromEntries(keys.map((k) => [k, (a.ms / 60_000) * (a[k] / n)]));
  };
  const describe = (v) => {
    const total = keys.reduce((t, k) => t + (v[k] ?? 0), 0);
    const unit = mode === "count" ? "reviews" : "min";
    return [`${fmt(total)} ${unit}`, ...keys.filter((k) => v[k]).map((k) => `${SERIES[k].name}: ${fmt(v[k])}`)];
  };
  const cols = bucketed(-(range - 1), 0, size, pick, describe);
  const inRange = s.history.filter((d) => d.day > -range);
  const total = inRange.reduce((t, d) => t + keys.reduce((n, k) => n + d[k], 0), 0);
  const ms = inRange.reduce((t, d) => t + d.ms, 0);
  return section(
    "Reviews",
    h("div.viz-toggle", {}, [["count", "Count"], ["time", "Time"]].map(([m, label]) =>
      h("button", { "aria-pressed": String(mode === m), onclick: () => window.dispatchEvent(new CustomEvent("stats:mode", { detail: m })) }, label))),
    legend(keys),
    barChart(cols, keys),
    summary([
      ["Days studied", `${inRange.length} of ${range} (${pct(inRange.length / range)})`],
      ["Total", `${fmt(total)} reviews · ${minutes(ms)}`],
      ["Average per day studied", inRange.length ? `${(total / inRange.length).toFixed(1)} reviews · ${minutes(ms / inRange.length)}` : "—"],
      ["Average over the period", `${(total / range).toFixed(1)} reviews per day`],
      total ? ["Average answer time", `${(ms / 1000 / total).toFixed(1)}s`] : null,
    ]),
  );
}

function countsSection(c) {
  const keys = ["new", "learn", "relearn", "young", "mature", "suspended"];
  const values = { new: c.new, learn: c.learning, relearn: c.relearning, young: c.young, mature: c.mature, suspended: c.suspended };
  const total = keys.reduce((t, k) => t + values[k], 0) || 1;
  return section(
    "Card counts",
    h("div.count-bar", {}, keys.filter((k) => values[k]).map((k) =>
      hoverable(h("div", { style: `flex:${values[k]};background:${SERIES[k].color}` }), () => [SERIES[k].name, `${fmt(values[k])} cards (${pct(values[k] / total)})`]))),
    h("table.viz-table", {}, h("tbody", {}, keys.map((k) =>
      h("tr", {}, h("td", {}, h("i.swatch", { style: `background:${SERIES[k].color}` }), SERIES[k].name), h("td.num", {}, fmt(values[k])), h("td.num.muted", {}, pct(values[k] / total))))),
      h("tfoot", {}, h("tr", {}, h("td", {}, "Total"), h("td.num", {}, fmt(total)), h("td", {})))),
    h("p.muted.small", {}, "Young cards have an interval under 21 days; mature cards, 21 days or more."),
  );
}

function intervalsSection(s) {
  if (!s.intervals.length) return null;
  const hi = Math.max(1, Math.ceil(quantile(s.intervals, 0.95)));
  return section(
    "Review intervals",
    histogram(s.intervals, { lo: 0, hi, bins: Math.min(30, hi), label: daysLabel }),
    summary([
      ["Average interval", daysLabel(mean(s.intervals))],
      ["Longest interval", daysLabel(Math.max(...s.intervals))],
    ]),
  );
}

function stabilitySection(s) {
  if (!s.stability.length) return null;
  const hi = Math.max(1, Math.ceil(quantile(s.stability, 0.95)));
  return section(
    "Card stability",
    histogram(s.stability, { lo: 0, hi, bins: Math.min(30, hi), label: daysLabel }),
    summary([["Average stability", daysLabel(mean(s.stability))]]),
    h("p.muted.small", {}, "How long until recall drops to 90%."),
  );
}

function difficultySection(s) {
  if (!s.difficulty.length) return null;
  const asPct = s.difficulty.map((d) => ((d - 1) / 9) * 100);
  return section(
    "Card difficulty",
    histogram(asPct, { lo: 0, hi: 100, bins: 10, label: (x) => `${Math.round(x)}%` }),
    summary([["Average difficulty", `${Math.round(mean(asPct))}%`]]),
  );
}

function retrievabilitySection(s) {
  if (!s.retrievability.length) return null;
  const asPct = s.retrievability.map((r) => r * 100);
  const lo = Math.min(70, Math.floor(quantile(asPct, 0.02) / 5) * 5);
  return section(
    "Card retrievability",
    histogram(asPct, { lo, hi: 100, bins: (100 - lo) / 5, label: (x) => `${Math.round(x)}%` }),
    summary([["Average retrievability", `${Math.round(mean(asPct))}%`]]),
    h("p.muted.small", {}, "The chance you'd recall each card right now."),
  );
}

function hoursSection(s) {
  const total = s.hours.reduce((t, x) => t + x.reviews, 0);
  if (!total) return null;
  const cols = s.hours.map((x, hour) => ({
    label: `${hour}:00`,
    values: { [ONE]: x.reviews },
    tip: [`${hour}:00–${hour + 1}:00`, `${fmt(x.reviews)} reviews (${pct(x.reviews / total)})`, x.reviews ? `${pct(x.correct / x.reviews)} correct` : ""],
  }));
  return section("Hourly breakdown", barChart(cols, [ONE], { xLabels: ["0:00", "12:00", "23:00"] }),
    h("p.muted.small", {}, "Reviews by hour of the day over the last year. Hover a bar for how often you passed."));
}

function buttonsSection(s) {
  const rows = [["learn", "Learning"], ["young", "Young"], ["mature", "Mature"]];
  return section(
    "Answer buttons",
    h("table.viz-table", {}, h("thead", {}, h("tr", {}, h("th", {}), h("th.num", {}, "Again"), h("th.num", {}, "Good"), h("th", {}, "Correct"))),
      h("tbody", {}, rows.map(([k, label]) => {
        const b = s.buttons[k];
        const n = b.again + b.good;
        return h("tr", {}, h("td", {}, label), h("td.num", {}, fmt(b.again)), h("td.num", {}, fmt(b.good)),
          h("td", {}, n ? h("span.meter", {}, h("span.meter-fill", { style: `width:${(100 * b.good) / n}%` }), h("span.meter-label", {}, pct(b.good / n))) : "—"));
      }))),
    h("p.muted.small", {}, "Over the last year."),
  );
}

function addedSection(s, range) {
  const byDay = new Map(s.added);
  const size = range > 30 ? 7 : 1;
  const cols = bucketed(-(range - 1), 0, size, (d) => ({ new: byDay.get(d) ?? 0 }), (v) => [`${fmt(v.new ?? 0)} cards added`]);
  const total = s.added.filter(([d]) => d > -range).reduce((t, [, n]) => t + n, 0);
  return section("Added", barChart(cols, ["new"]), summary([["Total", `${fmt(total)} cards`], ["Average", `${(total / range).toFixed(1)} per day`]]));
}

export async function statsView(deckId) {
  let range = loadRange();
  let mode = "count";
  mount(h("section.stats", {}, h("h1", {}, "Stats"), h("p.muted", {}, "Loading…")));
  let s;
  try {
    s = await api("GET", `/decks/${encodeURIComponent(deckId)}/stats?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`);
  } catch (err) {
    mount(h("section.stats", {}, h("h1", {}, "Stats"), h("p.error", {}, navigator.onLine ? `Couldn't load stats: ${err.message}` : "Stats need a connection.")));
    return;
  }

  function render() {
    hideTip();
    mount(
      h(
        "section.stats",
        {},
        h("div.row", {}, h("h1", {}, s.deck_name), h("a", { href: deckId === "all" ? "#/study/all" : `#/study/${deckId}` }, "Study")),
        h("div.viz-toggle.viz-range", {}, RANGES.map(([label, days]) =>
          h("button", { "aria-pressed": String(range === days), onclick: () => { range = days; saveRange(days); render(); } }, label))),
        todaySection(s.today),
        forecastSection(s, range),
        reviewsSection(s, range, mode),
        calendarSection(s),
        countsSection(s.counts),
        intervalsSection(s),
        retrievabilitySection(s),
        difficultySection(s),
        stabilitySection(s),
        hoursSection(s),
        buttonsSection(s),
        addedSection(s, range),
      ),
    );
  }
  const onMode = (e) => {
    mode = e.detail;
    render();
  };
  window.addEventListener("stats:mode", onMode);
  render();
  return () => {
    window.removeEventListener("stats:mode", onMode);
    hideTip();
  };
}
