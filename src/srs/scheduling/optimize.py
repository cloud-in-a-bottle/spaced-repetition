"""Fit FSRS's parameters to the review history, like anki's "Optimize" button. Uses fsrs-rs (the optimizer anki
itself runs) through its Python bindings.

Reviews are bucketed into study days (the optimizer works in whole days). For every card, each prefix of its history
that ends on a later day than the review before it becomes one training item, as anki does."""

import sqlite3
from collections.abc import Iterator
from datetime import datetime
from zoneinfo import ZoneInfo

import attr
import fsrs_rs_python as fsrs_rs

from srs.domain.settings import Settings

# fewer reviews than this and the fit isn't worth trusting (anki asks for a few hundred too)
MIN_ITEMS = 400


@attr.s(auto_attribs=True, frozen=True)
class Fit:
    log_loss: float
    # root mean square error between predicted and actual recall, binned (anki shows this as a percentage)
    rmse: float


@attr.s(auto_attribs=True, frozen=True)
class Optimization:
    reviews: int
    # training items (review histories that span at least one day)
    items: int
    current: Fit
    optimized: Fit
    parameters: list[float]
    # whether the optimized parameters fit your history better than the current ones
    better: bool


def _study_day(ms: int, zone: ZoneInfo, day_start_hour: int) -> int:
    local = datetime.fromtimestamp(ms / 1000, zone)
    return local.toordinal() - (1 if local.hour < day_start_hour else 0)


def _histories(conn: sqlite3.Connection, zone: ZoneInfo, day_start_hour: int) -> Iterator[list[tuple[int, int]]]:
    """(rating, study day) for each card's reviews in order."""
    rows = conn.execute(
        "SELECT card_id, rating, reviewed_at FROM reviews WHERE id NOT IN (SELECT review_id FROM voided_reviews) "
        "AND card_id IN (SELECT id FROM cards WHERE deleted = 0) ORDER BY card_id, reviewed_at, id"
    )
    current: str | None = None
    history: list[tuple[int, int]] = []
    for card_id, rating, at in rows:
        if card_id != current:
            if history:
                yield history
            current, history = card_id, []
        history.append((rating, _study_day(at, zone, day_start_hour)))
    if history:
        yield history


def training_items(conn: sqlite3.Connection, settings: Settings, tz: str) -> tuple[int, list[fsrs_rs.FSRSItem]]:
    """The number of reviews, and the training items built from them."""
    zone = ZoneInfo(tz)
    reviews, items = 0, []
    for history in _histories(conn, zone, settings.day_starts_at_hour):
        reviews += len(history)
        deltas = [0] + [b[1] - a[1] for a, b in zip(history, history[1:], strict=False)]
        steps = [fsrs_rs.FSRSReview(rating, delta) for (rating, _), delta in zip(history, deltas, strict=True)]
        for i in range(1, len(steps)):
            if deltas[i] > 0:
                item = fsrs_rs.FSRSItem(steps[: i + 1])
                if item.long_term_review_cnt() > 0:
                    items.append(item)
    return reviews, items


def _fit(parameters: list[float], items: list[fsrs_rs.FSRSItem]) -> Fit:
    e = fsrs_rs.FSRS(parameters).evaluate(items)
    return Fit(log_loss=e.log_loss, rmse=e.rmse_bins)


class NotEnoughReviews(Exception):
    pass


def optimize(settings: Settings, reviews: int, items: list[fsrs_rs.FSRSItem]) -> Optimization:
    """Takes a second or two for tens of thousands of reviews; run it outside a database transaction."""
    if len(items) < MIN_ITEMS:
        raise NotEnoughReviews(f"need more review history to optimize ({len(items)} of {MIN_ITEMS} usable reviews)")
    fitted = fsrs_rs.FSRS(list(fsrs_rs.DEFAULT_PARAMETERS)).compute_parameters(
        items, num_relearning_steps=len(settings.relearning_steps_minutes)
    )
    parameters = [round(p, 4) for p in fitted]
    current = _fit(fsrs_rs.check_and_fill_parameters(settings.fsrs_parameters), items)
    optimized = _fit(parameters, items)
    return Optimization(
        reviews=reviews,
        items=len(items),
        current=current,
        optimized=optimized,
        parameters=parameters,
        better=optimized.log_loss < current.log_loss,
    )
