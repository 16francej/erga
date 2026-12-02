// A document's versions as the settings popover shows them: the contract's
// shapes, and a version's time of day (how long ago is shared/time.ts's timeAgo).

export interface Version {
  readonly id: string;
  readonly n: number;
  readonly at: string;
  readonly authors: readonly string[];
  readonly description: string | null;
}
/** versions's answer. `pending`: edits since the current version, not cut into one yet. */
export interface Versions {
  readonly current: Version;
  readonly versions: readonly Version[];
  readonly total: number;
  readonly canEdit: boolean;
  readonly pending?: boolean;
}

/** How many versions the popover shows at first, and loads at a time after. */
export const RECENT = 10;

/** A time of day, with the date if it isn't today: "3:42 PM", "Oct 2, 3:42 PM". */
export function clock(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return d.toDateString() == new Date(now).toDateString()
    ? time
    : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}
