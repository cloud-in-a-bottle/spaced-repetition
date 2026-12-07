import attr
from litestar import delete
from litestar import get
from litestar import post
from litestar import put
from litestar.params import FromPath
from litestar.params import FromQuery
from litestar.params import JSONBody

from srs.api.deps import Db
from srs.core.decks import create_deck
from srs.core.decks import delete_deck
from srs.core.decks import update_deck_settings
from srs.core.stats import DeckStats
from srs.core.stats import deck_stats
from srs.domain.clock import now_ms
from srs.domain.errors import InvalidRequest
from srs.repo.changes import next_seq
from srs.repo.decks import Deck
from srs.repo.decks import get_deck
from srs.repo.decks import list_decks
from srs.repo.decks import update_deck
from srs.repo.settings import load_settings


@attr.s(auto_attribs=True, frozen=True)
class DeckInput:
    name: str
    # a review set (fixed at creation; ignored on update)
    ephemeral: bool = False
    promote_to: str | None = None


@get("/decks", sync_to_thread=True)
def decks_index(db: Db) -> list[Deck]:
    with db.transaction() as conn:
        return list_decks(conn)


@post("/decks", sync_to_thread=True)
def deck_create(db: Db, data: JSONBody[DeckInput]) -> Deck:
    with db.transaction() as conn:
        return create_deck(
            conn, data.name, next_seq(conn), now_ms(), ephemeral=data.ephemeral, promote_to=data.promote_to
        )


@put("/decks/{deck_id:str}", sync_to_thread=True)
def deck_update(db: Db, deck_id: FromPath[str], data: JSONBody[DeckInput]) -> Deck:
    with db.transaction() as conn:
        return update_deck_settings(conn, deck_id, data.name, data.promote_to, next_seq(conn))


@attr.s(auto_attribs=True, frozen=True)
class DeckLimitsInput:
    # None: no limit of the deck's own (the global limits in settings still apply)
    new_cards_per_day: int | None = None
    maximum_reviews_per_day: int | None = None


@put("/decks/{deck_id:str}/limits", sync_to_thread=True)
def deck_limits(db: Db, deck_id: FromPath[str], data: JSONBody[DeckLimitsInput]) -> Deck:
    for v in (data.new_cards_per_day, data.maximum_reviews_per_day):
        if v is not None and not 0 <= v <= 100_000:
            raise InvalidRequest("limits must be between 0 and 100000")
    with db.transaction() as conn:
        deck = attr.evolve(
            get_deck(conn, deck_id),
            new_cards_per_day=data.new_cards_per_day,
            maximum_reviews_per_day=data.maximum_reviews_per_day,
            seq=next_seq(conn),
        )
        update_deck(conn, deck)
        return deck


@delete("/decks/{deck_id:str}", sync_to_thread=True)
def deck_delete(db: Db, deck_id: FromPath[str], with_items: FromQuery[bool] = False) -> None:
    """Deleting a main deck that still has items needs `with_items=true` (its items and cards go too)."""
    with db.transaction() as conn:
        delete_deck(conn, deck_id, next_seq(conn), now_ms(), with_items=with_items)


@get("/decks/{deck_id:str}/stats", sync_to_thread=True)
def deck_stats_show(db: Db, deck_id: FromPath[str], tz: FromQuery[str | None] = None) -> DeckStats:
    """Stats for a deck ("all": every main deck). `tz` is the viewer's IANA time zone, for bucketing by day and hour."""
    with db.transaction() as conn:
        return deck_stats(conn, None if deck_id == "all" else deck_id, load_settings(conn), now_ms(), tz)
