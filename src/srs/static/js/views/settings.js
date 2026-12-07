import { deleteDeckDialog } from "./deck_menu.js";
import { api } from "../api.js";
import { getAll, getMeta } from "../db.js";
import { h, mount } from "../dom.js";
import { resync, sync } from "../sync.js";

function numberField(label, value, onchange, attrs = {}) {
  return h("label.field", {}, h("span.field-label", {}, label),
    h("input", { type: "number", value, oninput: (e) => onchange(Number(e.target.value)), ...attrs }));
}

function listField(label, values, onchange, hint) {
  return h("label.field", {}, h("span.field-label", {}, label),
    h("input", { value: values.join(", "), oninput: (e) => onchange(e.target.value.split(",").map((v) => v.trim()).filter(Boolean).map(Number)) }),
    h("span.muted.field-hint", {}, hint));
}

export async function settingsView() {
  const settings = structuredClone(await getMeta("settings"));
  const status = h("p.muted");

  async function save(e) {
    e.preventDefault();
    try {
      await api("PUT", "/settings", settings);
      await sync();
      status.textContent = "Saved. All cards were rescheduled under the new settings.";
    } catch (err) {
      status.textContent = `Couldn't save: ${err.message}`;
    }
  }

  async function decksSection() {
    const decks = (await getAll("decks")).sort((a, b) => a.name.localeCompare(b.name));
    const run = async (fn) => {
      try {
        await fn();
        await sync();
        settingsView();
      } catch (err) {
        alert(err.message);
      }
    };
    const main = decks.filter((d) => !d.ephemeral);
    // "Add to main deck" target for a review set; blank = the main deck with most items in the word's language
    const promoteSelect = (d) =>
      h("select", { onchange: (e) => run(() => api("PUT", `/decks/${d.id}`, { name: d.name, promote_to: e.target.value || null })) },
        h("option", { value: "" }, "add words to: (auto)"),
        main.map((m) => h("option", { value: m.id, selected: m.id === d.promote_to }, `add words to: ${m.name}`)));
    const row = (d) => h("li", {}, d.name,
      h("button.link", { onclick: () => {
        const name = prompt("Rename deck", d.name);
        if (name) run(() => api("PUT", `/decks/${d.id}`, { name, promote_to: d.promote_to }));
      } }, "rename"),
      h("button.link", { onclick: () => deleteDeckDialog(d, () => settingsView()) }, "delete"),
      d.ephemeral ? promoteSelect(d) : null);
    const reviewSets = decks.filter((d) => d.ephemeral);
    return h("section", {},
      h("h2", {}, "Decks"),
      h("ul.deck-admin", {}, main.map(row)),
      h("button", { onclick: () => {
        const name = prompt("New deck name");
        if (name) run(() => api("POST", "/decks", { name }));
      } }, "+ New deck"),
      h("h2", {}, "Review sets"),
      h("p.muted", {}, "Throwaway decks for cramming, eg the words of one episode. They don't count toward what you know, ",
        "ignore the new-cards-per-day limit, and each card has a button to add it to a main deck."),
      reviewSets.length ? h("ul.deck-admin", {}, reviewSets.map(row)) : null,
      h("button", { onclick: () => {
        const name = prompt("New review set name");
        if (name) run(() => api("POST", "/decks", { name, ephemeral: true }));
      } }, "+ New review set"),
    );
  }

  // Fit FSRS to your review history (anki's "Optimize"). Shows how well the new parameters would have predicted your
  // answers before you switch.
  function optimizerSection() {
    const out = h("div");
    const button = h("button", { onclick: run }, "Optimize");
    async function run() {
      button.disabled = true;
      out.replaceChildren(h("p.muted", {}, "Fitting to your review history…"));
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      let r;
      try {
        r = await api("POST", `/settings/optimize?tz=${encodeURIComponent(tz)}`, {});
      } catch (err) {
        out.replaceChildren(h("p.error", {}, navigator.onLine ? err.message : "Optimizing needs a connection."));
        button.disabled = false;
        return;
      }
      const pct = (x) => `${(100 * x).toFixed(2)}%`;
      out.replaceChildren(
        h("table.viz-table", {},
          h("thead", {}, h("tr", {}, h("th", {}), h("th.num", {}, "Log loss"), h("th.num", {}, "RMSE"))),
          h("tbody", {},
            h("tr", {}, h("td", {}, "Current"), h("td.num", {}, r.current.log_loss.toFixed(4)), h("td.num", {}, pct(r.current.rmse))),
            h("tr", {}, h("td", {}, "Optimized"), h("td.num", {}, r.optimized.log_loss.toFixed(4)), h("td.num", {}, pct(r.optimized.rmse))))),
        h("p.muted.small", {}, `From ${r.reviews.toLocaleString()} reviews. Lower is better for both: how far FSRS's predictions were `,
          "from whether you actually remembered."),
        r.better
          ? h("button.primary", { onclick: () => apply(r.parameters) }, "Use the optimized parameters")
          : h("p", {}, "Your current parameters already fit as well; nothing to change."),
      );
      button.disabled = false;
    }
    async function apply(parameters) {
      try {
        const latest = await api("GET", "/settings");
        await api("PUT", "/settings", { ...latest, fsrs_parameters: parameters });
        settings.fsrs_parameters = parameters;
        await sync();
        out.replaceChildren(h("p", {}, "Saved. All cards were rescheduled with the new parameters."));
      } catch (err) {
        out.append(h("p.error", {}, `Couldn't save: ${err.message}`));
      }
    }
    return h("section", {},
      h("h2", {}, "FSRS parameters"),
      h("p.muted", {}, "FSRS predicts when you'll forget each card. Optimizing fits its parameters to your own review history, ",
        "like anki's Optimize button. Worth redoing every month or so."),
      h("details.small", {}, h("summary", {}, "Current parameters"), h("code.params", {}, settings.fsrs_parameters.map((p) => p.toFixed(4)).join(", "))),
      button,
      out);
  }

  async function dictionariesSection() {
    const section = h("section", {}, h("h2", {}, "Dictionaries"));
    let timer = null;
    async function render() {
      let list;
      try {
        list = await api("GET", "/dictionaries");
      } catch (err) {
        section.replaceChildren(h("h2", {}, "Dictionaries"), h("p.muted", {}, `Unavailable offline (${err.message}).`));
        return;
      }
      const label = (d) => ({ installed: "installed", missing: "not installed", installing: `building… ${d.status.entries.toLocaleString()} entries`, failed: `failed: ${d.status.error}` })[d.status.state];
      section.replaceChildren(
        h("h2", {}, "Dictionaries"),
        h("p.muted", {}, "Offline dictionaries for the reader, built from Wiktionary (via kaikki.org; CC BY-SA). ",
          "They give definitions and match inflected words (zarpó → zarpar) to your deck. About 100 MB to download and a few minutes to build."),
        h("ul.deck-admin", {}, list.map((d) => h("li", {}, d.language, " — ", label(d),
          d.status.state === "installing" ? null
            : h("button.link", { onclick: async () => { await api("POST", `/dictionaries/${d.language}/install`); render(); } },
                d.status.state === "installed" ? "update" : "install")))));
      clearTimeout(timer);
      if (list.some((d) => d.status.state === "installing")) timer = setTimeout(render, 3000);
    }
    render();
    return section;
  }

  mount(
    h("div", {},
      h("form.editor", { onsubmit: save },
        h("h1", {}, "Settings"),
        numberField("Desired retention", settings.desired_retention, (v) => (settings.desired_retention = v), { step: 0.01, min: 0.5, max: 0.99 }),
        numberField("New cards per day", settings.new_cards_per_day, (v) => (settings.new_cards_per_day = v), { min: 0 }),
        h("label.field", {}, h("span.field-label", {}, "Maximum reviews per day"),
          h("input", { type: "number", min: 0, value: settings.maximum_reviews_per_day ?? "", placeholder: "no limit",
            oninput: (e) => (settings.maximum_reviews_per_day = e.target.value.trim() === "" ? null : Number(e.target.value)) }),
          h("span.muted.field-hint", {}, "Both limits cover all decks together; each deck can have its own too (its ⋯ menu → Deck options).")),
        numberField("Maximum interval (days)", settings.maximum_interval_days, (v) => (settings.maximum_interval_days = v), { min: 1 }),
        numberField("Next day starts at (hour)", settings.day_starts_at_hour, (v) => (settings.day_starts_at_hour = v), { min: 0, max: 23 }),
        listField("Learning steps (minutes)", settings.learning_steps_minutes, (v) => (settings.learning_steps_minutes = v), "eg 1, 10"),
        listField("Relearning steps (minutes)", settings.relearning_steps_minutes, (v) => (settings.relearning_steps_minutes = v), "eg 10"),
        h("button.primary", { type: "submit" }, "Save"),
        status,
      ),
      optimizerSection(),
      await decksSection(),
      await dictionariesSection(),
      h("section", {},
        h("h2", {}, "More"),
        h("p", {}, h("a", { href: "#/templates" }, "Edit card templates")),
        h("button", { onclick: () => resync().then(() => alert("Re-downloaded everything.")).catch((e) => alert(e.message)) },
          "Re-download all data"),
      ),
    ),
  );
}
