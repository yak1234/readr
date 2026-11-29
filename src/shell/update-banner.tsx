// A slim line above the page when a newer Readr has been released: Download opens the release's page in the
// browser, Later hides the line until Readr is next opened.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AvailableUpdate } from "../../shared/types";
import { api } from "../lib/api";
import { useReadrSettings } from "./settings-provider";

/** How often the window asks again (the app itself asks GitHub at most every six hours). */
const ASK_EVERY_MS = 60 * 60 * 1000;

export function UpdateBanner() {
  const { t } = useTranslation();
  const { c } = useReadrSettings();
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const ask = () => void api.availableUpdate().then((u) => u && setUpdate(u), () => undefined);
    ask();
    const timer = window.setInterval(ask, ASK_EVERY_MS);
    return () => window.clearInterval(timer);
  }, []);

  if (!update || hidden) return null;
  const button = { border: "none", background: "transparent", padding: 0, fontSize: 11, cursor: "pointer", fontFamily: "inherit" } as const;
  return (
    <div data-update-available={update.version} style={{ display: "flex", gap: 12, alignItems: "baseline", padding: "6px 16px", fontSize: 11, color: c.muted, background: c.panel, borderBottom: `1px solid ${c.border}` }}>
      <span>{t("app.updateAvailable", { version: update.version })}</span>
      <button onClick={() => void api.openUpdatePage().catch(() => undefined)} style={{ ...button, color: c.text, textDecoration: "underline" }}>{t("app.updateDownload")}</button>
      <button onClick={() => setHidden(true)} style={{ ...button, color: c.muted, marginLeft: "auto" }}>{t("app.updateLater")}</button>
    </div>
  );
}
