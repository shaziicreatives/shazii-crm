"use client";

import { Sparkles, Hand, Undo2, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";

interface AiThreadBannerProps {
  accountOn: boolean | null;
  active: boolean;
  busy: boolean;
  handoffSummary?: string | null;
  onToggle: () => void;
}

/** Always says who is handling this chat: the AI or a person. */
export function AiThreadBanner({
  accountOn,
  active,
  busy,
  handoffSummary,
  onToggle,
}: AiThreadBannerProps) {
  const t = useTranslations("Inbox.aiBanner");

  if (accountOn === null) return null; // still loading

  if (!active) {
    return (
      <Banner tone="muted">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">
            {accountOn ? t("pausedTitle") : t("offInSettings")}
          </p>
          {handoffSummary && (
            <p className="line-clamp-4 break-words text-muted-foreground" title={handoffSummary}>
              {handoffSummary}
            </p>
          )}
        </div>
        {accountOn && (
          <BannerButton onClick={onToggle} busy={busy} icon={Undo2}>
            {t("resume")}
          </BannerButton>
        )}
      </Banner>
    );
  }

  return (
    <Banner tone="primary">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Sparkles className="h-3.5 w-3.5 flex-shrink-0 text-primary" />
        <span className="truncate font-semibold text-primary">
          {t("activeText")}
        </span>
      </div>
      <BannerButton onClick={onToggle} busy={busy} icon={Hand}>
        {t("takeOver")}
      </BannerButton>
    </Banner>
  );
}

function Banner({
  tone,
  children,
}: {
  tone: "primary" | "muted";
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 border-b px-3 py-2 text-xs sm:px-4",
        tone === "primary"
          ? "border-primary/40 bg-primary/15"
          : "border-border bg-muted/40",
      )}
    >
      {children}
    </div>
  );
}

function BannerButton({
  onClick,
  busy,
  icon: Icon,
  children,
}: {
  onClick: () => void;
  busy: boolean;
  icon: typeof Hand;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="inline-flex flex-shrink-0 items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-60"
    >
      {busy ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <Icon className="h-3 w-3" />
      )}
      {children}
    </button>
  );
}
