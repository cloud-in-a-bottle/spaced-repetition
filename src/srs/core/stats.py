"""Deck statistics, like anki's stats screen: today's work, the due forecast, review history, card counts, and the
distributions of intervals, difficulty and recall.

Reviews don't record what state the card was in, so each is classified from the gap since the card's previous review:
the first review is "learn"; one within 12 hours of the last is a learning (or relearning, once the card has had a real
review) step; anything later is a "review". Good enough for charts, and it needs no replay."""

import math
import sqlite3
from collections import defaultdict
from datetime import datetime
from datetime import timedelta
from zoneinfo import ZoneInfo
from zoneinfo import ZoneInfoNotFoundError

import attr

from srs.domain.settings import Settings
from srs.repo.decks import get_deck

DAY_MS = 86_400_000
STEP_GAP_MS = 12 * 3_600_000
MATURE_DAYS = 21
HISTORY_DAYS = 365
FORECAST_DAYS = 365


@attr.s(auto_attribs=True, frozen=True)
class DayActivity:
    day: int  # days from today (0 = today, -1 = yesterday)
    learn: int
    relearn: int
    young: int  # reviews of cards with an interval under 21 days
    mature: int
    again: int
    ms: int


@attr.s(auto_attribs=True, frozen=True)
class Today:
    cards: int
    reviews: int
    ms: int
    again: int
    learn: int
    review: int
    relearn: int
    # share of today's reviews of mature cards answered Good (None when there were none)
    mature_correct: float | None


@attr.s(auto_attribs=True, frozen=True)
class CardCounts:
    new: int
    learning: int
    relearning: int
    young: int
    mature: int
    suspended: int


@attr.s(auto_attribs=True, frozen=True)
class Buttons:
    again: int
    good: int


@attr.s(auto_attribs=True, frozen=True)
class Hour:
    reviews: int
    correct: int


@attr.s(auto_attribs=True, frozen=True)
class DeckStats:
    deck_id: str | None
    deck_name: str
    today: Today
    counts: CardCounts
    # review cards due on each day from today (overdue ones count as today), plus learning cards due today
    forecast: list[int]
    # days with reviews in the last year, oldest first
    history: list[DayActivity]
    # cards added each day in the last year: [day offset, count]
    added: list[list[int]]
    # current interval in days of each review card
    intervals: list[int]
    # FSRS difficulty of each studied card, 1-10
    difficulty: list[float]
    # current probability of recall of each review card, 0-1
    retrievability: list[float]
    # stability in days of each studied card
    stability: list[float]
    # answers over the last year by the card's maturity at the time
    buttons: dict[str, Buttons]
    # reviews by local hour of day over the last year
    hours: list[Hour]


def _zone(tz: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(tz or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def _study_day_start(now: int, zone: ZoneInfo, start_hour: int) -> int:
    local = datetime.fromtimestamp(now / 1000, zone)
    start = local.replace(hour=start_hour, minute=0, second=0, microsecond=0)
    if start > local:
        start -= timedelta(days=1)
    return int(start.timestamp() * 1000)


def _decay(settings: Settings) -> float:
    w = settings.fsrs_parameters
    return -w[20] if len(w) > 20 else -0.5


def deck_stats(
    conn: sqlite3.Connection, deck_id: str | None, settings: Settings, now: int, tz: str | None
) -> DeckStats:
    """Stats for one deck, or for all main decks (review sets left out) when deck_id is None."""
    params: tuple[str, ...]
    if deck_id is None:
        deck_filter, params, name = "d.ephemeral = 0", (), "All decks"
    else:
        deck_filter, params, name = "d.id = ?", (deck_id,), get_deck(conn, deck_id).name
    cards = conn.execute(
        "SELECT c.id, c.state, c.due, c.last_review, c.stability, c.difficulty, c.suspended, c.created_at "
        "FROM cards c JOIN items i ON i.id = c.item_id JOIN decks d ON d.id = i.deck_id "
        f"WHERE c.deleted = 0 AND i.deleted = 0 AND {deck_filter}",
        params,
    ).fetchall()
    reviews = conn.execute(
        "SELECT r.card_id, r.rating, r.reviewed_at, r.duration_ms FROM reviews r "
        "JOIN cards c ON c.id = r.card_id JOIN items i ON i.id = c.item_id JOIN decks d ON d.id = i.deck_id "
        f"WHERE c.deleted = 0 AND i.deleted = 0 AND {deck_filter} "
        "AND r.id NOT IN (SELECT review_id FROM voided_reviews) ORDER BY r.card_id, r.reviewed_at, r.id",
        params,
    ).fetchall()

    zone = _zone(tz)
    today_start = _study_day_start(now, zone, settings.day_starts_at_hour)
    history_start = today_start - (HISTORY_DAYS - 1) * DAY_MS

    def day_of(ms: int) -> int:
        return math.floor((ms - today_start) / DAY_MS)

    # --- cards
    counts: dict[str, int] = defaultdict(int)
    forecast = [0] * FORECAST_DAYS
    added: dict[int, int] = defaultdict(int)
    intervals, difficulty, retrievability, stability = [], [], [], []
    decay = _decay(settings)
    factor = 0.9 ** (1 / decay) - 1
    for c in cards:
        if c["created_at"] >= history_start:
            added[day_of(c["created_at"])] += 1
        if c["state"] != "new" and c["difficulty"] is not None:
            difficulty.append(round(c["difficulty"], 2))
        if c["state"] != "new" and c["stability"] is not None:
            stability.append(round(c["stability"], 2))
        if c["suspended"]:
            counts["suspended"] += 1
            continue
        state = c["state"]
        if state == "review":
            interval = max(0, round((c["due"] - (c["last_review"] or c["due"])) / DAY_MS))
            intervals.append(interval)
            counts["mature" if interval >= MATURE_DAYS else "young"] += 1
            forecast[min(FORECAST_DAYS - 1, max(0, day_of(c["due"])))] += 1
            if c["stability"] and c["last_review"] is not None:
                elapsed = max(0.0, (now - c["last_review"]) / DAY_MS)
                retrievability.append(round((1 + factor * elapsed / c["stability"]) ** decay, 3))
        elif state in ("learning", "relearning"):
            counts[state] += 1
            if day_of(c["due"]) <= 0:
                forecast[0] += 1
        else:
            counts["new"] += 1

    # --- reviews
    days: dict[int, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    buttons = {k: {"again": 0, "good": 0} for k in ("learn", "young", "mature")}
    hours = [[0, 0] for _ in range(24)]
    today_cards: set[str] = set()
    mature_today = [0, 0]  # reviews, correct
    prev_card, prev_at, reviewed = None, 0, False
    for r in reviews:
        if r["card_id"] != prev_card:
            prev_card, prev_at, reviewed = r["card_id"], 0, False
            gap = None
        else:
            gap = r["reviewed_at"] - prev_at
        if gap is None:
            kind = "learn"
        elif gap < STEP_GAP_MS:
            kind = "relearn" if reviewed else "learn"
        else:
            kind = "review"
            reviewed = True
        prev_at = r["reviewed_at"]
        if r["reviewed_at"] < history_start:
            continue
        good = r["rating"] > 1
        maturity = "learn" if kind != "review" else "mature" if gap and gap >= MATURE_DAYS * DAY_MS else "young"
        day = days[day_of(r["reviewed_at"])]
        day[kind if kind != "review" else maturity] += 1
        day["ms"] += min(r["duration_ms"] or 0, 60_000)  # anki caps an answer at 60s too
        if not good:
            day["again"] += 1
        buttons[maturity]["good" if good else "again"] += 1
        hour = datetime.fromtimestamp(r["reviewed_at"] / 1000, zone).hour
        hours[hour][0] += 1
        hours[hour][1] += int(good)
        if r["reviewed_at"] >= today_start:
            today_cards.add(r["card_id"])
            if maturity == "mature":
                mature_today[0] += 1
                mature_today[1] += int(good)

    t = days.get(0, {})
    today = Today(
        cards=len(today_cards),
        reviews=sum(t.get(k, 0) for k in ("learn", "relearn", "young", "mature")),
        ms=t.get("ms", 0),
        again=t.get("again", 0),
        learn=t.get("learn", 0),
        review=t.get("young", 0) + t.get("mature", 0),
        relearn=t.get("relearn", 0),
        mature_correct=mature_today[1] / mature_today[0] if mature_today[0] else None,
    )
    return DeckStats(
        deck_id=deck_id,
        deck_name=name,
        today=today,
        counts=CardCounts(**{k: counts[k] for k in ("new", "learning", "relearning", "young", "mature", "suspended")}),
        forecast=forecast,
        history=[
            DayActivity(
                day=d,
                learn=v["learn"],
                relearn=v["relearn"],
                young=v["young"],
                mature=v["mature"],
                again=v["again"],
                ms=v["ms"],
            )
            for d, v in sorted(days.items())
        ],
        added=[[d, n] for d, n in sorted(added.items())],
        intervals=intervals,
        difficulty=difficulty,
        retrievability=retrievability,
        stability=stability,
        buttons={k: Buttons(**v) for k, v in buttons.items()},
        hours=[Hour(reviews=n, correct=c) for n, c in hours],
    )
