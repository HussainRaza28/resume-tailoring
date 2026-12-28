/**
 * Keeping the answers the person gives, so a question only has to be answered
 * once. After Autofill, the fields it had no answer for are watched, and what
 * the person puts in them is saved with their own answers. The popup can also
 * save every answer on a page that was filled in without Autofill.
 *
 * Never kept: files, consent boxes, passwords, and questions about identity
 * numbers, bank details, birth dates and signatures (answers.ts).
 */
import type { Profile } from "../profile";
import { keep } from "./answers";
import { choiceLabel, datePickerValue, hasValue, labelOf } from "./dom";
import { type Candidate, candidates, hasChosenItems, isSearchBox, keyOf, sectionOf } from "./engine";
import { type FieldKey, valueFor } from "./keys";
import { live } from "./live";
import type { Site } from "./sites";

const clean = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const lines = (els: Iterable<Element>) => Array.from(els, clean).filter(Boolean).join("\n");

/** What a field is answered with now, in the page's words. "" while it has no answer. */
export function shownAnswer(c: Candidate): string {
  switch (c.kind) {
    case "group":
      return c.inputs.map(live).filter((x) => x.checked).map(choiceLabel).join("\n");
    case "buttons": {
      const chosen = c.buttons.map(live).find((b) => b.getAttribute("aria-pressed") === "true" || /active|selected/.test(b.className));
      return clean(chosen);
    }
    case "datepicker":
      return datePickerValue(live(c.el));
    case "combobox": {
      const el = live(c.el);
      const box = el.closest("[class*='select__control'], [class*='container']") ?? el.parentElement;
      const picked = lines(box?.querySelectorAll("[class*='single-value'], [class*='singleValue'], [class*='multi-value__label'], [class*='multiValueLabel']") ?? []);
      if (picked) return picked;
      if (el instanceof HTMLInputElement) return el.value.trim();
      return /^select\b/i.test(clean(el)) ? "" : clean(el);
    }
    case "control": {
      const el = live(c.el);
      if (el instanceof HTMLSelectElement) return hasValue(el) ? clean(el.selectedOptions[0]) : "";
      if (el instanceof HTMLInputElement && (el.type === "file" || el.type === "checkbox")) return "";
      if (el instanceof HTMLInputElement && isSearchBox(el)) {
        return hasChosenItems(el) ? lines(el.closest("[data-automation-id^='formField-']")?.querySelectorAll("[data-automation-id='selectedItem']") ?? []) : "";
      }
      return el.value.trim();
    }
  }
}

const target = (c: Candidate): HTMLElement => (c.kind === "group" ? c.inputs[0] : c.el);

/** Every answer on the page now that the profile didn't have, added to it. ``labels`` are the questions kept. */
export function keepPage(root: ParentNode, profile: Profile, site: Site | null): { profile: Profile; labels: string[] } {
  const labels: string[] = [];
  let next = profile;
  for (const c of candidates(site?.formRoot?.(root) ?? root)) {
    const el = target(c);
    // Roles and schools are entries of their own, not questions.
    if (sectionOf(el)) continue;
    const answer = shownAnswer(c);
    if (!answer) continue;
    const label = c.kind === "buttons" ? labelOf(c.el) : site?.reportLabel?.(el) || labelOf(el);
    const key = keyOf(el, label, site);
    // What the profile answers, it already answers its own way.
    if (key && valueFor(key, next)) continue;
    const kept = keep(next, label, key, answer);
    if (!kept) continue;
    next = kept;
    labels.push(label);
  }
  return { profile: next, labels };
}

/** How long after the last click or key to look at the fields again. */
export const LOOK_AFTER_MS = 600;

/**
 * Watch the fields Autofill had no answer for, and hand over each answer once
 * it's given. A box still being typed in waits until the person leaves it.
 * Returns a function that stops watching.
 */
export function watchAnswers(
  fields: Candidate[],
  labels: Map<HTMLElement, string>,
  site: Site | null,
  onAnswer: (label: string, key: FieldKey | null, answer: string) => void,
): () => void {
  if (!fields.length) return () => undefined;
  const told = new Map<Candidate, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    for (const c of fields) {
      const el = live(target(c));
      const doc = el.ownerDocument;
      if (doc.activeElement === el && doc.hasFocus() && el.matches("input:not([type='radio'], [type='checkbox']), textarea")) continue;
      const answer = shownAnswer(c);
      if (!answer || told.get(c) === answer) continue;
      told.set(c, answer);
      const label = labels.get(c.el) ?? labelOf(el);
      onAnswer(label, keyOf(el, label, site), answer);
    }
  };
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(look, LOOK_AFTER_MS);
  };
  const events = ["change", "focusout", "click", "keyup"] as const;
  for (const type of events) document.addEventListener(type, soon, true);
  // Going to the next page: whatever has been answered by now is kept.
  window.addEventListener("pagehide", look);
  return () => {
    clearTimeout(timer);
    for (const type of events) document.removeEventListener(type, soon, true);
    window.removeEventListener("pagehide", look);
  };
}
