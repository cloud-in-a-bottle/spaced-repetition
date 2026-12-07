import { h } from "../dom.js";

// Popup menus (a button that opens a list of actions) and modal dialogs, shared by the deck and card menus.

let openMenu = null;

export function closeMenu() {
  openMenu?.remove();
  openMenu = null;
  document.removeEventListener("pointerdown", onOutside, true);
  document.removeEventListener("keydown", onEscape, true);
}

function onOutside(e) {
  if (openMenu && !openMenu.contains(e.target) && !e.target.closest?.(".menu-button")) closeMenu();
}

function onEscape(e) {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeMenu();
  }
}

export function dotsIcon() {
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

// One menu entry: closes the menu, then runs `action`. `kind` adds a class (eg "danger").
export function menuItem(label, action, { kind = "", hint = null } = {}) {
  return h(`button.deck-menu-item${kind ? `.${kind}` : ""}`, { role: "menuitem", onclick: () => { closeMenu(); action(); } },
    label, hint ? h("span.key-hint", {}, hint) : null);
}

// A button that toggles a menu. `build()` returns the menu's children; `key` tells menus apart.
export function menuButton(button, key, build) {
  button.classList.add("menu-button");
  button.setAttribute("aria-haspopup", "menu");
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    const wasOpen = openMenu?.dataset.key === key;
    closeMenu();
    if (wasOpen) return;
    openMenu = h("div.deck-menu", { role: "menu", "data-key": key }, build());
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

// A modal dialog holding `children`; removed from the page when closed.
export function openDialog(...children) {
  const dialog = h("dialog.popup", {}, children);
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
