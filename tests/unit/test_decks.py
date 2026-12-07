from litestar.testing import TestClient

from srs.domain.clock import now_ms
from tests.unit.helpers import DAY_MS
from tests.unit.helpers import add_lexeme
from tests.unit.helpers import sync


def test_deck_stats_classifies_reviews_and_counts_cards(client: TestClient, deck_id: str) -> None:  # type: ignore[type-arg]
    lx = add_lexeme(client, deck_id, "hablar", "to speak")
    add_lexeme(client, deck_id, "comer", "to eat")
    card = next(
        c for c in sync(client)["cards"] if c["item_id"] == lx["id"] and c["template_id"] == "lexeme-recognize"
    )
    t = now_ms() - 3 * DAY_MS
    reviews = [
        {"id": "a", "card_id": card["id"], "rating": 3, "reviewed_at": t, "duration_ms": 4000},  # learn
        {"id": "b", "card_id": card["id"], "rating": 3, "reviewed_at": t + 600_000, "duration_ms": 3000},  # learn step
        {
            "id": "c",
            "card_id": card["id"],
            "rating": 1,
            "reviewed_at": t + 2 * DAY_MS,
            "duration_ms": 90_000,
        },  # review
        {"id": "d", "card_id": card["id"], "rating": 3, "reviewed_at": t + 2 * DAY_MS + 600_000, "duration_ms": 2000},
    ]
    sync(client, 0, reviews)

    r = client.get(f"/api/decks/{deck_id}/stats", params={"tz": "America/Los_Angeles"})
    assert r.status_code == 200, r.text
    s = r.json()
    history = s["history"]
    assert sum(d["learn"] for d in history) == 2
    assert sum(d["young"] for d in history) == 1
    assert sum(d["relearn"] for d in history) == 1
    assert sum(d["again"] for d in history) == 1
    assert sum(d["ms"] for d in history) == 4000 + 3000 + 60_000 + 2000  # a slow answer counts as 60s
    assert s["buttons"]["young"] == {"again": 1, "good": 0}
    assert s["buttons"]["learn"] == {"again": 0, "good": 3}
    assert s["counts"]["new"] == 3  # comer's two cards and hablar's other side
    assert len(s["difficulty"]) == 1
    assert sum(h["reviews"] for h in s["hours"]) == 4
    assert client.get("/api/decks/all/stats").status_code == 200
    assert client.get("/api/decks/nope/stats").status_code == 404


def test_deleting_decks(client: TestClient, deck_id: str) -> None:  # type: ignore[type-arg]
    from tests.unit.helpers import add_form

    assert client.delete(f"/api/decks/{deck_id}").status_code == 400  # the only main deck
    other = client.post("/api/decks", json={"name": "Conjugation"}).json()["id"]
    lx = add_lexeme(client, deck_id, "hablar", "to speak")
    form = add_form(client, other, lx["id"], "hablo", {"person": "1st"})
    assert client.delete(f"/api/decks/{deck_id}").status_code == 400  # not empty
    r = client.delete(f"/api/decks/{deck_id}", params={"with_items": "true"})
    assert r.status_code == 400 and "1 in Conjugation" in r.json()["detail"]  # a form elsewhere needs hablar

    assert client.delete(f"/api/decks/{other}", params={"with_items": "true"}).status_code == 204
    assert client.get(f"/api/items/{form['id']}").status_code == 404
    spare = client.post("/api/decks", json={"name": "Spare"}).json()["id"]
    assert client.delete(f"/api/decks/{deck_id}", params={"with_items": "true"}).status_code == 204
    assert [d["id"] for d in client.get("/api/decks").json()] == [spare]
    assert all(c["deleted"] for c in sync(client)["cards"] if c["item_id"] == lx["id"])
