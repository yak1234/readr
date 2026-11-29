// Is there a newer Readr? The app asks GitHub for the project's latest release and, if its version is later
// than this one, offers the release's page (where the download link is). Nothing is downloaded or installed
// by Readr itself, and nothing about the reader is sent: it is a plain request for a public page.

import semver from "semver";
import type { AvailableUpdate } from "../shared/types";

const REPO = "yak1234/readr";
export const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const LATEST_RELEASE = `https://api.github.com/repos/${REPO}/releases/latest`;

/** How often a running app asks again. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** How soon it asks again after a check that failed (offline, GitHub unreachable). */
export const RETRY_AFTER_MS = 15 * 60 * 1000;

/** The release, if it is a finished one later than `current`. `release` is GitHub's answer, whatever it is. */
export function newerRelease(current: string, release: unknown): AvailableUpdate | null {
  if (!release || typeof release !== "object") return null;
  const r = release as { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown };
  if (r.draft || r.prerelease || typeof r.tag_name !== "string") return null;
  const version = semver.valid(semver.clean(r.tag_name));
  if (!version || semver.prerelease(version) || !semver.valid(current) || !semver.gt(version, current)) return null;
  // The link is opened in the reader's browser: only ever Readr's own releases.
  const url = typeof r.html_url === "string" && r.html_url.startsWith(`${RELEASES_PAGE}/`) ? r.html_url : RELEASES_PAGE;
  return { version, url };
}

/** GitHub's latest release of Readr. */
export async function loadLatestRelease(): Promise<unknown> {
  const res = await fetch(LATEST_RELEASE, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res.json();
}

export interface UpdateCheck {
  /** The newer version, if there is one. Asks GitHub at most once per interval (after a failure, again in 15 minutes); offline, the last answer stands. */
  latest(): Promise<AvailableUpdate | null>;
}

export function createUpdateCheck({ current, load = loadLatestRelease, everyMs = CHECK_EVERY_MS, retryMs = RETRY_AFTER_MS, now = Date.now }: { current: string; load?: () => Promise<unknown>; everyMs?: number; retryMs?: number; now?: () => number }): UpdateCheck {
  let found: AvailableUpdate | null = null;
  /** When it may ask again: an interval after an answer, sooner after a failure. */
  let nextAt: number | null = null;
  let asking: Promise<AvailableUpdate | null> | null = null;
  return {
    latest() {
      if (asking) return asking;
      if (nextAt !== null && now() < nextAt) return Promise.resolve(found);
      const askedAt = now();
      nextAt = askedAt + everyMs;
      asking = load()
        .then(
          (release) => (found = newerRelease(current, release)),
          () => {
            nextAt = askedAt + Math.min(retryMs, everyMs);
            return found;
          },
        )
        .finally(() => (asking = null));
      return asking;
    },
  };
}
