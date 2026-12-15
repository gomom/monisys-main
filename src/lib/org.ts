/**
 * Helpers for the Organization and Productivity ratings admin pages (K1).
 * Pure functions so they can be unit-tested; the database enforces the same rules.
 */

export type DeptNode = { id: string; name: string; parent_id: string | null };
export type DeptRow<T extends DeptNode = DeptNode> = T & { depth: number; path: string };

export const MAX_DEPARTMENT_DEPTH = 8;
export const RATINGS = ["productive", "neutral", "unproductive"] as const;
export type Rating = (typeof RATINGS)[number];
export const CATEGORY_KEY_RE = /^[a-z0-9][a-z0-9 _-]{0,63}$/;

/**
 * Depth-first, name-sorted flat list for rendering a tree with indentation.
 * Rows whose parent is missing (deleted, or another company's) become roots; rows caught in a
 * cycle (should not happen: the database rejects cycles) are appended at depth 0 so none is lost.
 */
export function buildDepartmentTree<T extends DeptNode>(departments: readonly T[]): DeptRow<T>[] {
  const byId = new Map(departments.map((d) => [d.id, d]));
  const children = new Map<string | null, T[]>();
  for (const d of departments) {
    const parent = d.parent_id && byId.has(d.parent_id) && d.parent_id !== d.id ? d.parent_id : null;
    const list = children.get(parent) ?? [];
    list.push(d);
    children.set(parent, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.name.localeCompare(b.name));

  const out: DeptRow<T>[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number, prefix: string) => {
    for (const d of children.get(parent) ?? []) {
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      const path = prefix ? `${prefix} / ${d.name}` : d.name;
      out.push({ ...d, depth, path });
      walk(d.id, depth + 1, path);
    }
  };
  walk(null, 0, "");
  for (const d of departments) {
    if (!seen.has(d.id)) out.push({ ...d, depth: 0, path: d.name });
  }
  return out;
}

/** The department and everything below it (a department cannot move under these). */
export function subtreeIds(departments: readonly DeptNode[], rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of departments) {
      if (d.parent_id && result.has(d.parent_id) && !result.has(d.id)) {
        result.add(d.id);
        grew = true;
      }
    }
  }
  return result;
}

/** Valid parents for a department: not itself or its descendants. */
export function parentOptions<T extends DeptNode>(departments: readonly T[], forId: string | null): DeptRow<T>[] {
  const excluded = forId ? subtreeIds(departments, forId) : new Set<string>();
  return buildDepartmentTree(departments).filter((d) => !excluded.has(d.id));
}

/** Agent identities are matched case-insensitively and trimmed, as the database stores them. */
export function normalizeIdentity(value: string): string | null {
  const v = value.trim().toLowerCase();
  return v.length >= 1 && v.length <= 256 ? v : null;
}

/** Display name proposed for a username such as "CORP\\alice" (matches the server's rule). */
export function nameFromUsername(username: string): string {
  const v = username.trim();
  const tail = v.slice(v.lastIndexOf("\\") + 1);
  return (tail || v).slice(0, 128);
}

export function validateEmployeeInput(input: { fullName: string; email: string; title: string }): string | null {
  const name = input.fullName.trim();
  if (name.length < 1 || name.length > 128) return "Name must be 1-128 characters";
  const email = input.email.trim();
  if (email && (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) return "Email address is not valid";
  if (input.title.trim().length > 128) return "Title must be at most 128 characters";
  return null;
}

export function validateCategoryKey(key: string): string | null {
  return CATEGORY_KEY_RE.test(key) ? null : "Key: lowercase letters, digits, space, _ or -, max 64 characters";
}

export type ActivityTotals = {
  active_seconds: number;
  productive_seconds: number;
  unproductive_seconds: number;
};

/** Productive share of active time, 0-100 with one decimal; null when there was no activity. */
export function productiveShare(t: ActivityTotals | undefined): number | null {
  if (!t || !(t.active_seconds > 0)) return null;
  return Math.round((t.productive_seconds / t.active_seconds) * 1000) / 10;
}

export const RATING_LABEL: Record<Rating | "undefined", string> = {
  productive: "Productive",
  neutral: "Neutral",
  unproductive: "Unproductive",
  undefined: "Undefined",
};

export const WEEK_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
