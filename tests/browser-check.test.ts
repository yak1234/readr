import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeBrowserCheck } from "../electron/browser-check";

// What Readr once saved as a Le Monde article.
const FASTLY = `Client Challenge
A required part of this site couldn’t load. This may be due to a browser extension, network issues, or browser settings. Please check your connection, disable any ad blockers, or try using a different browser.

is verifying your browser...`;

test("Le Monde's Fastly check is a browser check, by its title or by its text alone", () => {
  assert.equal(looksLikeBrowserCheck({ title: "Client Challenge", text: FASTLY }), true);
  assert.equal(looksLikeBrowserCheck({ title: "Le Monde", text: FASTLY }), true);
  assert.equal(looksLikeBrowserCheck({ title: "Client Challenge", text: "" }), true);
});

test("other services' checks are recognised", () => {
  assert.equal(looksLikeBrowserCheck({ title: "Just a moment...", text: "Verifying you are human. This may take a few seconds." }), true);
  assert.equal(looksLikeBrowserCheck({ title: "Un instant…", text: "" }), true);
  assert.equal(looksLikeBrowserCheck({ title: "example.com", text: "Checking your browser before accessing example.com." }), true);
  assert.equal(looksLikeBrowserCheck({ title: "example.com", text: "Enable JavaScript and cookies to continue" }), true);
});

test("an article is not a check, even one about browser checks", () => {
  const article = "Les sites de presse multiplient les contrôles. « Verifying your browser », affiche l’écran. ".repeat(40);
  assert.equal(looksLikeBrowserCheck({ title: "Pourquoi les sites vérifient votre navigateur", text: article }), false);
  assert.equal(looksLikeBrowserCheck({ title: "Qui est Gadi Eisenkot ?", text: "Benyamin Nétanyahou pourrait bientôt quitter le poste de premier ministre." }), false);
  assert.equal(looksLikeBrowserCheck({ title: "", text: "" }), false);
});
