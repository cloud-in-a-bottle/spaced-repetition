from zoneinfo import ZoneInfo
from zoneinfo import ZoneInfoNotFoundError

from litestar import get
from litestar import post
from litestar import put
from litestar.params import FromQuery
from litestar.params import JSONBody

from srs.api.deps import Db
from srs.core.settings import update_settings
from srs.domain.errors import InvalidRequest
from srs.domain.settings import Settings
from srs.repo.changes import next_seq
from srs.repo.settings import load_settings
from srs.scheduling.optimize import NotEnoughReviews
from srs.scheduling.optimize import Optimization
from srs.scheduling.optimize import optimize
from srs.scheduling.optimize import training_items


@get("/settings", sync_to_thread=True)
def settings_show(db: Db) -> Settings:
    with db.transaction() as conn:
        return load_settings(conn)


@put("/settings", sync_to_thread=True)
def settings_save(db: Db, data: JSONBody[Settings]) -> Settings:
    with db.transaction() as conn:
        update_settings(conn, data, next_seq(conn))
        return load_settings(conn)


@post("/settings/optimize", sync_to_thread=True)
def settings_optimize(db: Db, tz: FromQuery[str] = "UTC") -> Optimization:
    """Fit FSRS parameters to the review history (tz: the owner's time zone, for study days). Nothing changes until
    the result's parameters are saved with PUT /settings."""
    try:
        ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        tz = "UTC"
    with db.transaction() as conn:
        settings = load_settings(conn)
        reviews, items = training_items(conn, settings, tz)
    try:
        return optimize(settings, reviews, items)
    except NotEnoughReviews as e:
        raise InvalidRequest(str(e)) from e
