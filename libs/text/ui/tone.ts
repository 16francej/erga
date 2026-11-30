// The page's tone, for the look of the editor's parts on it (dark on a dark page): its background, its root's, or its
// body's when the root has none, as the browser would. Read when asked (after a change applied to the page, after a
// render), when a stylesheet loads, and when the page's own script switches themes (a class or style on <html> or
// <body>), at most once a task.

/** Tells `tell` whether the page in `win` is dark, while it is watched. */
export function pageTone(win: Window, tell: (dark: boolean) => void) {
  const d = win.document as Document & { ergaDark?: boolean };
  let observer: MutationObserver | null = null,
    watched = false,
    queued = false;
  function sync() {
    if (!watched) return;
    const transparent = (cs: CSSStyleDeclaration) =>
      cs.backgroundImage == "none" && /^(transparent|rgba\([^)]*,\s*0\))$/.test(cs.backgroundColor);
    let cs = win.getComputedStyle(d.documentElement);
    if (transparent(cs) && d.body) cs = win.getComputedStyle(d.body);
    const rgb = cs.backgroundColor.match(/[\d.]+/g)?.map(Number);
    const clear = !rgb || rgb.length < 3 || rgb[3] === 0;
    tell(!clear && (0.2126 * rgb![0] + 0.7152 * rgb![1] + 0.0722 * rgb![2]) / 255 < 0.45);
  }
  function queue() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      sync();
    });
  }
  return {
    /** Reads the tone again, soon. */
    queue,
    /** Watches the page from now on, and reads its tone at once. */
    watch() {
      watched = true;
      observer ??= new MutationObserver(queue);
      observer.disconnect();
      observer.observe(d.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
      if (d.body) observer.observe(d.body, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
      sync();
      if (d.ergaDark) return;
      d.ergaDark = true;
      // (A stylesheet's load event doesn't bubble: heard on its way down.)
      d.addEventListener(
        "load",
        (e) => {
          if ((e.target as Element).localName == "link") queue();
        },
        true
      );
    },
    /** The page is no longer watched. */
    stop() {
      watched = false;
      observer?.disconnect();
    },
  };
}
