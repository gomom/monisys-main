import { useState } from "react";
import { Download, EyeOff, Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { PURPOSE_MAX, PURPOSE_MIN, requestScreenshotUrl, setEvidencePurpose, useEvidencePurpose } from "@/lib/evidence";

interface Props {
  screenshotId: string;
  alt: string;
  className?: string;
  /** Small tiles: show only a compact "view" control. */
  compact?: boolean;
  /** Show a download control once the image is loaded. */
  allowDownload?: boolean;
}

/**
 * Screenshot placeholder that loads the image only on an explicit, audited request.
 * Clicks never bubble to the parent (tiles often open a lightbox on click).
 */
export function EvidenceImage({ screenshotId, alt, className, compact, allowDownload }: Props) {
  const purpose = useEvidencePurpose();
  const [draft, setDraft] = useState("");
  const [askPurpose, setAskPurpose] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [redaction, setRedaction] = useState<string>("none");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (p: string, disposition: "view" | "download" = "view") => {
    setLoading(true);
    setError(null);
    try {
      const res = await requestScreenshotUrl(screenshotId, p, disposition);
      if (disposition === "download") {
        window.open(res.url, "_blank", "noopener,noreferrer");
      } else {
        setUrl(res.url);
        setRedaction(res.redaction);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Access denied");
    } finally {
      setLoading(false);
    }
  };

  const start = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (purpose) void load(purpose);
    else setAskPurpose(true);
  };

  const confirmPurpose = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const p = draft.trim();
    if (p.length < PURPOSE_MIN || p.length > PURPOSE_MAX) {
      setError(`Purpose must be ${PURPOSE_MIN}-${PURPOSE_MAX} characters`);
      return;
    }
    setEvidencePurpose(p);
    setAskPurpose(false);
    void load(p);
  };

  if (url) {
    return (
      <div className={cn("relative", className)} onClick={(e) => e.stopPropagation()}>
        <img src={url} alt={alt} className="h-full w-full object-contain" onError={() => { setUrl(null); setError("Image could not be displayed (link expired or file unreadable). View again to retry."); }} />
        {redaction !== "none" && <Badge className="absolute left-2 top-2" variant="secondary"><EyeOff className="mr-1 h-3 w-3" /> {redaction}</Badge>}
        {allowDownload && purpose && (
          <Button size="icon" variant="secondary" className="absolute right-2 top-2 h-8 w-8" aria-label="Download (audited)"
            onClick={(e) => { e.stopPropagation(); void load(purpose, "download"); }}>
            <Download className="h-4 w-4" />
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 p-2 text-center", className)} onClick={(e) => e.stopPropagation()}>
      {askPurpose ? (
        <form onSubmit={confirmPurpose} className="w-full max-w-xs space-y-2">
          <p className="text-xs text-muted-foreground">State why you need to view this evidence. It is recorded in the audit log.</p>
          <Input autoFocus value={draft} maxLength={PURPOSE_MAX} placeholder="e.g. Investigating incident #42"
            onChange={(e) => setDraft(e.target.value)} onClick={(e) => e.stopPropagation()} />
          <div className="flex justify-center gap-2">
            <Button size="sm" type="submit">Continue</Button>
            <Button size="sm" type="button" variant="ghost" onClick={(e) => { e.stopPropagation(); setAskPurpose(false); }}>Cancel</Button>
          </div>
        </form>
      ) : (
        <>
          <Lock className={cn("text-muted-foreground/50", compact ? "h-5 w-5" : "h-8 w-8")} />
          <Button size="sm" variant="outline" onClick={start} disabled={loading} className="h-7 text-xs">
            {loading ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null} View (audited)
          </Button>
        </>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
