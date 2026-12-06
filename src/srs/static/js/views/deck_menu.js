import { h } from "../dom.js";
import { increaseNewLimit, newCardSummary } from "../queue.js";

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
    const item = (label, action) =>
      h("button.deck-menu-item", { role: "menuitem", onclick: () => { closeMenu(); action(); } }, label);
    openMenu = h(
      "div.deck-menu",
      { role: "menu", "data-deck": deck.id },
      deck.ephemeral || deck.all ? null : item("Increase today's new card limit…", () => newLimitDialog(deck)),
      item(deck.all ? "Stats" : "Deck stats", () => (location.hash = `#/stats/${deck.id}`)),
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
