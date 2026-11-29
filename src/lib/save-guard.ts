/**
 * Whether a lookup popup may add its word to the flashcards yet. A card is keyed on the dictionary form
 * and carries the translation, so one added while the lookup is still loading (or after it failed)
 * would be keyed on the text as clicked, with no translation: a duplicate of the right card later.
 * Same rule as the right-click Add (cardPhrase).
 */
export function lookupAllowsSave(state: "loading" | "ready" | "offline"): boolean {
  return state === "ready";
}
