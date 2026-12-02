// The save mark, left of the buttons' bar (shared/browser/save-mark.ts), as a person sees it: in the editor and on the
// admin pages.
import type { Page } from "playwright-core";
import { until } from "./fixtures";

/**
 * The mark's save state: "saved", "saving" (the gray circle) or "error" (the red x); null: the page has no mark. "saved"
 * is the gray check for a few seconds after a save, and no mark before the first save and after (markThere).
 */
export const markOf = (page: Page) => page.evaluate(() => document.getElementById("save-state")?.dataset.at ?? null).catch(() => null);

/**
 * Waits for the mark to say "saved". A failure says what the page still saved, as far as the tab knows: what the page's
 * scripts told the mark last, each source with its state and when (from this function's first call on the page); the
 * rows that hold a value that is not saved; the last requests that have their answers (one with no answer yet is not
 * among them); whether the tab shows; and where the focus is. (The mark stayed "saving" for 7.5 s one time, in a gate under load, and
 * "expected saving to be saved" named no cause.)
 */
export async function markSaved(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __saves?: string[]; ergaSave?: { set(key: string, at: string, ...more: unknown[]): void } };
    if (w.__saves || !w.ergaSave) return;
    const said: string[] = (w.__saves = []),
      set = w.ergaSave.set;
    w.ergaSave.set = (key, at, ...more) => {
      said.push(`${Math.round(performance.now())} ${key} ${at}`);
      set(key, at, ...more);
    };
  });
  await until(
    async () => (await markOf(page)) == "saved",
    5_000,
    "the save mark is at saved",
    () =>
      page.evaluate(() => ({
        now: Math.round(performance.now()),
        mark: document.getElementById("save-state")?.className,
        said: (window as unknown as { __saves?: string[] }).__saves?.slice(-12),
        unsaved: [...document.querySelectorAll<HTMLElement>("[data-unsaved]")].map((e) => e.dataset.live ?? e.className),
        answered: (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
          .filter((e) => /\/api\/(tools|news)\//.test(e.name))
          .slice(-8)
          .map((e) => `${Math.round(e.startTime)}-${Math.round(e.responseEnd)} ${e.responseStatus} ${e.name.replace(/^.*\/api\//, "")}`),
        shows: document.visibilityState,
        focus: ((a) => a && `${a.tagName.toLowerCase()}#${a.id}.${a.className}`)(document.activeElement),
      }))
  );
}

/** Whether the mark is on the page: not before the first save, and not after its check faded away. */
export const markThere = (page: Page) => page.evaluate(() => !!document.querySelector<HTMLElement>("#save-state .save-mark")?.offsetWidth);

/** The mark's card: its words while it shows, else null. */
export const markCard = (page: Page) =>
  page.evaluate(() => {
    const c = document.getElementById("save-card");
    return c && getComputedStyle(c).visibility == "visible" ? c.innerText : null;
  });

/**
 * From now on, in `window.__marks`: each state the mark showed, in turn, also for a moment, with the check's end
 * ("saved, fading", "saved, gone"). `marksSeen` and `marksShown` read them.
 */
export const watchMark = (page: Page) =>
  page.evaluate(() => {
    const save = document.getElementById("save-state")!,
      seen: string[] = ((window as any).__marks = []),
      end = () => (save.classList.contains("gone") ? ", gone" : save.classList.contains("fading") ? ", fading" : "");
    new MutationObserver(() => seen.push(save.dataset.at + end())).observe(save, {
      attributes: true,
      attributeFilter: ["data-at", "class"],
    });
  });
/** (Each one time: the mark is drawn again with the same state too.) */
const once = (all: string[]) => all.filter((x, i) => x != all[i - 1]);
/** What the mark showed, with the check's end: "saving", "saved", "saved, fading", "saved, gone". */
export const marksShown = async (page: Page) => once(await page.evaluate(() => (window as any).__marks as string[]));
/** The save states only: "saving", "saved". */
export const marksSeen = async (page: Page) => once((await marksShown(page)).map((x) => x.split(",")[0]));
