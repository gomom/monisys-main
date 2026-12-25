export type RatingKey = "productive" | "neutral" | "unproductive" | "undefined" | "idle";

/** Stacking and legend order. Colours are the r-<key> classes in enterprise.css. */
export const RATINGS: readonly { key: RatingKey; label: string }[] = [
  { key: "productive", label: "Productive" },
  { key: "neutral", label: "Neutral" },
  { key: "unproductive", label: "Unproductive" },
  { key: "undefined", label: "Not rated" },
  { key: "idle", label: "Idle" },
];

export const ratingLabel = (rating: "productive" | "neutral" | "unproductive" | null): string =>
  RATINGS.find((r) => r.key === (rating ?? "undefined"))?.label ?? "Not rated";
