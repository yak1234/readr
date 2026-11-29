import { test } from "node:test";
import assert from "node:assert/strict";
import { drawerOpen, toggleDrawer } from "../src/lib/settings";

test("articles and videos drawers open independently", () => {
  let open = ["articles:fr"];
  assert.equal(drawerOpen(open, "articles:fr"), true);
  assert.equal(drawerOpen(open, "videos:fr"), false);
  open = toggleDrawer(open, "videos:fr");
  assert.deepEqual(open, ["articles:fr", "videos:fr"]);
  open = toggleDrawer(open, "articles:fr");
  assert.deepEqual(open, ["videos:fr"]);
});

test("a language saved by an older version opens its articles drawer, and closes cleanly", () => {
  assert.equal(drawerOpen(["fr"], "articles:fr"), true);
  assert.equal(drawerOpen(["fr"], "videos:fr"), false);
  assert.deepEqual(toggleDrawer(["fr", "ar"], "articles:fr"), ["ar"]);
});

test("live drawers: a videos drawer saved by an older version opens as live", () => {
  assert.equal(drawerOpen(["videos:fr"], "live:fr"), true);
  assert.equal(drawerOpen(["videos:fr"], "articles:fr"), false);
  assert.deepEqual(toggleDrawer(["videos:fr", "articles:ar"], "live:fr"), ["articles:ar"]);
  assert.deepEqual(toggleDrawer(["articles:ar"], "live:fr"), ["articles:ar", "live:fr"]);
});
