import { api } from "../api.js";
import { get, getAll, getMeta } from "../db.js";
import { h } from "../dom.js";
import { increaseNewLimit, newCardSummary } from "../queue.js";
import { sync } from "../sync.js";
import { dotsIcon, menuButton, menuItem, openDialog } from "./popup.js";

// A deck's options menu (the ⋯ button on the deck list and the study screen).

// "All decks" has a menu too, with just the stats (new card limits are per deck).
export const ALL_DECKS = { id: "all", name: "All decks", all: true };

export function deckMenuButton(deck) {
  const button = h("button.deck-menu-button", { title: "Deck options", "aria-label": `${deck.name} options` }, dotsIcon());
  return menuButton(button, `deck:${deck.id}`, () => [
    deck.ephemeral || deck.all ? null : menuItem("Deck options…", () => deckOptionsDialog(deck)),
    deck.ephemeral || deck.all ? null : menuItem("Increase today's new card limit…", () => newLimitDialog(deck)),
    menuItem(deck.all ? "Stats" : "Deck stats", () => (location.hash = `#/stats/${deck.id}`)),
    deck.all ? null : menuItem("Rename…", () => renameDeck(deck)),
    deck.all ? null : menuItem(deck.ephemeral ? "Delete review set…" : "Delete deck…", () => deleteDeckDialog(deck), { kind: "danger" }),
  ]);
}

// The deck's own daily limits, within the global ones in Settings.
async function deckOptionsDialog(deck) {
  const settings = await getMeta("settings");
  const current = (await get("decks", deck.id)) ?? deck;
  const numberInput = (value) => h("input", { type: "number", min: 0, value: value ?? "", placeholder: "no limit of its own" });
  const newInput = numberInput(current.new_cards_per_day);
  const revInput = numberInput(current.maximum_reviews_per_day);
  const error = h("p.error");
  const globalRev = settings.maximum_reviews_per_day == null ? "no review limit" : `${settings.maximum_reviews_per_day} reviews`;
  const dialog = openDialog(
    h("form", { method: "dialog", onsubmit: save },
      h("h2", {}, "Deck options"),
      h("p.muted", {}, deck.name),
      h("label.field", {}, h("span.field-label", {}, "New cards per day"), newInput),
      h("label.field", {}, h("span.field-label", {}, "Maximum reviews per day"), revInput),
      h("p.muted.small", {}, `Leave blank for no limit of the deck's own. The limits for all decks together still apply `,
        `(${settings.new_cards_per_day} new cards and ${globalRev} a day; change them in `, h("a", { href: "#/settings" }, "Settings"), ")."),
      error,
      h("div.row.popup-actions", {},
        h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"),
        h("button.primary", { type: "submit" }, "Save"))),
  );
  async function save(e) {
    e.preventDefault();
    const value = (input) => (input.value.trim() === "" ? null : Math.max(0, Math.floor(Number(input.value))));
    try {
      await api("PUT", `/decks/${encodeURIComponent(deck.id)}/limits`, {
        new_cards_per_day: value(newInput),
        maximum_reviews_per_day: value(revInput),
      });
    } catch (err) {
      error.textContent = navigator.onLine ? err.message : "Changing deck options needs a connection.";
      return;
    }
    dialog.close();
    await afterDeckChange();
  }
}

async function newLimitDialog(deck) {
  const { waiting, leftToday, dailyLimit } = await newCardSummary(deck.id);
  const input = h("input", { type: "number", min: 1, max: Math.max(1, waiting), value: Math.max(1, Math.min(10, waiting - leftToday) || 10), required: true });
  const dialog = h(
    "dialog.popup",
    { onclose: () => dialog.remove() },
    h(
      "form",
      { method: "dialog" },
      h("h2", {}, "Increase today's new card limit"),
      h("p.muted", {}, deck.name),
      h("p", {}, `${waiting.toLocaleString()} new cards not started yet. `,
        leftToday ? `${leftToday} can still be started today` : "Today's new cards are used up",
        ` (daily limit ${dailyLimit}).`),
      h("label.field", {}, h("span.field-label", {}, "Start this many more today"), input),
      h(
        "div.row.popup-actions",
        {},
        h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"),
        h("button.primary", { type: "submit", value: "ok" }, "Increase"),
      ),
    ),
  );
  dialog.querySelector("form").addEventListener("submit", async (e) => {
    const count = Math.floor(Number(input.value));
    if (!(count > 0)) {
      e.preventDefault();
      return;
    }
    await increaseNewLimit(deck.id, count);
    window.dispatchEvent(new Event("srs:data-changed"));
  });
  document.body.append(dialog);
  dialog.showModal();
  input.select();
}

async function afterDeckChange() {
  try {
    await sync();
  } finally {
    window.dispatchEvent(new Event("srs:data-changed"));
  }
}

async function renameDeck(deck) {
  const name = prompt("Rename deck", deck.name)?.trim();
  if (!name || name === deck.name) return;
  try {
    await api("PUT", `/decks/${deck.id}`, { name, promote_to: deck.promote_to ?? null });
    await afterDeckChange();
    if (location.hash.includes(deck.id)) location.reload();
  } catch (err) {
    alert(navigator.onLine ? err.message : "Renaming needs a connection.");
  }
}

// Confirm, then delete. A main deck with cards asks you to type its name: its items, cards and their history go.
export async function deleteDeckDialog(deck, onDone = null) {
  const cards = (await getAll("cards")).filter((c) => c.deck_id === deck.id);
  const items = new Set(cards.map((c) => c.item_id)).size;
  const reviewed = cards.filter((c) => c.state !== "new").length;
  const typeName = !deck.ephemeral && cards.length > 0;
  const input = typeName ? h("input", { autocomplete: "off", placeholder: deck.name }) : null;
  const error = h("p.error");
  const what = cards.length
    ? `${items.toLocaleString()} item${items === 1 ? "" : "s"} (${cards.length.toLocaleString()} cards, ${reviewed.toLocaleString()} studied)`
    : "no cards";
  const dialog = h(
    "dialog.popup",
    { onclose: () => dialog.remove() },
    h(
      "form",
      { method: "dialog" },
      h("h2", {}, deck.ephemeral ? "Delete review set" : "Delete deck"),
      h("p.muted", {}, deck.name),
      h("p", {}, `It has ${what}.`, " ",
        deck.ephemeral
          ? "They'll be deleted with it; words you added to a main deck stay there."
          : cards.length ? "They'll be deleted with it, along with their review history. This can't be undone." : ""),
      typeName ? h("label.field", {}, h("span.field-label", {}, "Type the deck's name to confirm"), input) : null,
      error,
      h("div.row.popup-actions", {},
        h("button", { type: "button", onclick: () => dialog.close() }, "Cancel"),
        h("button.danger-solid", { type: "submit" }, "Delete")),
    ),
  );
  dialog.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (typeName && input.value.trim() !== deck.name) {
      error.textContent = "The name doesn't match.";
      return;
    }
    try {
      await api("DELETE", `/decks/${encodeURIComponent(deck.id)}${cards.length ? "?with_items=true" : ""}`);
    } catch (err) {
      error.textContent = navigator.onLine ? err.message : "Deleting needs a connection.";
      return;
    }
    dialog.close();
    if (location.hash.includes(deck.id)) location.hash = "#/";
    await afterDeckChange();
    onDone?.();
  });
  document.body.append(dialog);
  dialog.showModal();
  input?.focus();
}
