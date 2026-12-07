-- A colored flag on a card, to come back to it later (0 = none, 1-4 = red, orange, green, blue).
ALTER TABLE cards ADD COLUMN flag INTEGER NOT NULL DEFAULT 0;
-- Per-deck daily limits, on top of the global ones in settings (NULL: no limit of the deck's own).
ALTER TABLE decks ADD COLUMN new_cards_per_day INTEGER;
ALTER TABLE decks ADD COLUMN maximum_reviews_per_day INTEGER;
