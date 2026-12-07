"""Per-card controls used while studying: flags, suspending a whole item, and card info."""

import attr
from litestar import get
from litestar import put
from litestar.params import FromPath
from litestar.params import JSONBody

from srs.api.deps import Db
from srs.domain.errors import InvalidRequest
from srs.domain.schedule import CardState
from srs.repo.cards import cards_for_items
from srs.repo.cards import get_card
from srs.repo.cards import upsert_card
from srs.repo.changes import next_seq
from srs.repo.items import get_item
from srs.repo.reviews import reviews_for_card
from srs.repo.settings import load_settings
from srs.scheduling.replay import replay_steps

FLAGS = range(0, 5)  # 0 = none, 1-4 = red, orange, green, blue


@attr.s(auto_attribs=True, frozen=True)
class FlagInput:
    flag: int


@put("/cards/{card_id:str}/flag", sync_to_thread=True)
def card_flag(db: Db, card_id: FromPath[str], data: JSONBody[FlagInput]) -> None:
    if data.flag not in FLAGS:
        raise InvalidRequest("flag must be 0 (none) to 4")
    with db.transaction() as conn:
        card = get_card(conn, card_id)
        upsert_card(conn, attr.evolve(card, flag=data.flag, seq=next_seq(conn)))


@attr.s(auto_attribs=True, frozen=True)
class SuspendItemInput:
    suspended: bool


@put("/items/{item_id:str}/suspended", sync_to_thread=True)
def item_suspend(db: Db, item_id: FromPath[str], data: JSONBody[SuspendItemInput]) -> None:
    """Suspend (or unsuspend) every card of an item."""
    with db.transaction() as conn:
        get_item(conn, item_id)
        seq = next_seq(conn)
        for card in cards_for_items(conn, [item_id]):
            if not card.deleted and card.suspended != data.suspended:
                upsert_card(conn, attr.evolve(card, suspended=data.suspended, seq=seq))


@attr.s(auto_attribs=True, frozen=True)
class ReviewLine:
    reviewed_at: int
    rating: int
    duration_ms: int | None
    # the card's state when answered: new / learning / review / relearning
    state: CardState
    # after the answer
    interval_ms: int
    stability: float | None
    difficulty: float | None
    source: str


@attr.s(auto_attribs=True, frozen=True)
class CardInfo:
    card_id: str
    item_id: str
    created_at: int
    reviews: list[ReviewLine]


@get("/cards/{card_id:str}/info", sync_to_thread=True)
def card_info(db: Db, card_id: FromPath[str]) -> CardInfo:
    """A card's review history, newest first, with what each answer did to its schedule."""
    with db.transaction() as conn:
        card = get_card(conn, card_id)
        steps = replay_steps(card.created_at, reviews_for_card(conn, card_id), load_settings(conn))
    lines = [
        ReviewLine(
            reviewed_at=s.review.reviewed_at,
            rating=int(s.review.rating),
            duration_ms=s.review.duration_ms,
            state=s.before,
            interval_ms=s.after.due - s.review.reviewed_at,
            stability=s.after.stability,
            difficulty=s.after.difficulty,
            source=s.review.source,
        )
        for s in steps
    ]
    return CardInfo(card_id=card.id, item_id=card.item_id, created_at=card.created_at, reviews=lines[::-1])
