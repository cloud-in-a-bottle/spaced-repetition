import { api } from "../api.js";
import { getAll } from "../db.js";
import { h } from "../dom.js";
import { increaseNewLimit, newCardSummary } from "../queue.js";
import { sync } from "../sync.js";

// A deck's options menu (the ⋯ button on the deck list and the study screen).

// "All decks" has a menu too, with just the stats (new card limits are per deck).
export const ALL_DECKS = { id: "all", name: "All decks", all: true };

let openMenu = null;

function closeMenu() {
  openMenu?.remove();
  openMenu = null;
  document.removeEventListener("pointerdown", onOutside, true);
  document.removeEventListener("keydown", onEscape, true);
}

function onOutside(e) {
  if (openMenu && !openMenu.contains(e.target) && !e.target.closest?.(".deck-menu-button")) closeMenu();
}

function onEscape(e) {
  if (e.key === "Escape") closeMenu();
}

function dotsIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  for (const cx of [3, 8, 13]) {
    const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    dot.setAttribute("cx", cx);
    dot.setAttribute("cy", 8);
    dot.setAttribute("r", 1.6);
    svg.append(dot);
  }
  return svg;
}

export function deckMenuButton(deck) {
  const button = h("button.deck-menu-button", { title: "Deck options", "aria-haspopup": "menu", "aria-label": `${deck.name} options` }, dotsIcon());
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    const wasOpen = openMenu?.dataset.deck === deck.id;
    closeMenu();
    if (wasOpen) return;
    const item = (label, action, kind = "") =>
      h(`button.deck-menu-item${kind ? `.${kind}` : ""}`, { role: "menuitem", onclick: () => { closeMenu(); action(); } }, label);
    openMenu = h(
      "div.deck-menu",
      { role: "menu", "data-deck": deck.id },
      deck.ephemeral || deck.all ? null : item("Increase today's new card limit…", () => newLimitDialog(deck)),
      item(deck.all ? "Stats" : "Deck stats", () => (location.hash = `#/stats/${deck.id}`)),
      deck.all ? null : item("Rename…", () => renameDeck(deck)),
      deck.all ? null : item(deck.ephemeral ? "Delete review set…" : "Delete deck…", () => deleteDeckDialog(deck), "danger"),
    );
    document.body.append(openMenu);
    const r = button.getBoundingClientRect();
    const width = openMenu.offsetWidth;
    openMenu.style.top = `${r.bottom + window.scrollY + 4}px`;
    openMenu.style.left = `${Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)) + window.scrollX}px`;
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onEscape, true);
    window.addEventListener("hashchange", closeMenu, { once: true });
  });
  return button;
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
