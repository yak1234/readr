import test from "node:test";
import assert from "node:assert/strict";
import { looksPaywalled } from "../electron/paywall";

test("subscriber label on a signed-in short article is not a paywall", () => {
  const text = "Voir aussi | Article réservé à nos abonnés Comment la popularité …";
  assert.equal(looksPaywalled(text, 269), false);
});

test("truncation marker on a short article is a paywall", () => {
  const text = "… Il vous reste 72 % de cet article à lire. La suite est réservée aux abonnés.";
  assert.equal(looksPaywalled(text, 180), true);
});

test("login prompt on a short article is a paywall", () => {
  assert.equal(looksPaywalled("Déjà abonné ? Se connecter", 150), true);
});

test("truncation marker on a long article is not a paywall", () => {
  assert.equal(looksPaywalled("Pour lire la suite", 900), false);
});
