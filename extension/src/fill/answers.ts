/**
 * The person's own questions and answers: the ones they typed on the profile
 * page, and the ones kept from applications they filled in.
 *
 * Two forms rarely word a question the same way, so a question matches when
 * nearly all of its words do. The words that change an answer have to agree
 * exactly: a "not", a number.
 */
import type { Profile, SavedAnswer } from "../profile";
import { ENTRY_KEYS, type FieldKey, normalize, normalizeLabel, valueFor } from "./keys";

const FILLER = new Set(
  (
    "a an and any are as at be been by can could did do does for from had has have how i if in into is it its many may me much my of on or our " +
    "per please so such that the their there this to us was we were what when where which will with would you your yours yourself"
  ).split(" "),
);
const FLIPS = new Set(["not", "no", "never", "without", "except", "unless", "don't", "won't", "can't", "cannot"]);

/** A question's telling words, without plurals and verb endings: "What are your pronouns?" is "pronoun". */
export function words(question: string): string[] {
  const all = normalizeLabel(question)
    .split(" ")
    .map((w) => w.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter((w) => w && !FILLER.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, "") : w));
  return [...new Set(all)];
}

const strict = (ws: string[]) => ws.filter((w) => FLIPS.has(w) || /\d/.test(w)).sort().join(" ");

export interface Match {
  answer: string;
  /** The same question, give or take punctuation and filler words. */
  same: boolean;
}

/** The saved answer for a question on a form, or null. */
export function findAnswer(label: string, answers: SavedAnswer[]): Match | null {
  const asked = words(label);
  if (!asked.length) return null;
  let best: { answer: string; score: number } | null = null;
  for (const { question, answer } of answers) {
    if (!answer.trim()) continue;
    const kept = words(question);
    if (!kept.length || strict(kept) !== strict(asked)) continue;
    const shared = kept.filter((w) => asked.includes(w)).length;
    if (shared === kept.length && shared === asked.length) return { answer, same: true };
    let score = shared / (kept.length + asked.length - shared);
    // A box named in a word or three ("Pronouns", "Expected salary") is found inside a short question.
    if (kept.length <= 3 && shared === kept.length && asked.length <= kept.length + 3) score = Math.max(score, 0.8);
    if (score >= 0.8 && (!best || score > best.score)) best = { answer, score };
  }
  return best && { answer: best.answer, same: false };
}

/** Questions whose answers are never kept: identity numbers, money, passwords, codes, birth dates and signatures. */
const PRIVATE =
  /\bssn\b|social security|social insurance|national id|passport|licen[sc]e (number|no)|\btax\b.*\b(id|number)|card number|\bcvv\b|\bcvc\b|bank|routing|account number|\biban\b|password|passcode|\bpin\b|verification|one-time|captcha|security (code|question)|date of birth|birth ?da(te|y)|\bdob\b|signature|sign here|\binitials\b/;

export function isPrivate(label: string): boolean {
  return PRIVATE.test(normalizeLabel(label));
}

const LONGEST_QUESTION = 400;
const LONGEST_ANSWER = 5_000;

/** Whether a question and its answer are worth keeping for the next form. */
export function worthKeeping(label: string, answer: string): boolean {
  return words(label).length > 0 && label.length <= LONGEST_QUESTION && !!answer.trim() && answer.length <= LONGEST_ANSWER && !isPrivate(label);
}

/** The answers with this one added, or changed when the question is already there. Null when nothing changes. */
export function withAnswer(answers: SavedAnswer[], question: string, answer: string): SavedAnswer[] | null {
  const key = words(question).sort().join(" ");
  const at = answers.findIndex((a) => words(a.question).sort().join(" ") === key);
  if (at < 0) return [...answers, { question: question.trim(), answer }];
  if (answers[at].answer === answer) return null;
  return answers.map((a, i) => (i === at ? { ...a, answer } : a));
}

/** Fields of the profile that a page's answer goes straight into when the profile has none yet. */
const PLAIN = new Set<FieldKey>(["firstName", "middleName", "lastName", "email", "phone", "street", "street2", "city", "postalCode", "linkedin", "github", "portfolio", "pronouns"]);

/** The profile with one more answer in it. Null when it had it already, or the answer isn't one to keep. */
export function keep(profile: Profile, label: string, key: FieldKey | null, answer: string): Profile | null {
  if (!worthKeeping(label, answer)) return null;
  if (key === "resume" || (key && ENTRY_KEYS[key])) return null;
  if (key && PLAIN.has(key) && !valueFor(key, profile)) return { ...profile, [key]: answer };
  if (key && normalize(valueFor(key, profile)) === normalize(answer)) return null;
  if (findAnswer(label, profile.answers)?.answer === answer) return null;
  const answers = withAnswer(profile.answers, label, answer);
  return answers && { ...profile, answers };
}
