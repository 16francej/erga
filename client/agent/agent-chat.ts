// The agent panel's conversation, as both agents' panels draw it: the
// editor's and the admin's, on every admin page.
// It renders the transcript into the panel's log, keeps it
// following the agent's output as a terminal does, and shows a message the
// moment it's sent, dimmed until the agent's host echoes it back (or with
// "Not sent" and a way to try again): sends.ts has each message's states. The
// styles are style.css's (.agent-log, .msg-*), so both panels look the same.
//
// While the agent works and the log's last line does not show it (contracts/http/agent-log.ts, showsWork), the log ends with
// "Working…": from the moment a message is sent, before the server has it, until the answer's first word, its first
// call, or its failure. Before, a sent message showed nothing more until the model's first word, however long that took.
//
// The agent's work (contracts/http/agent-log.ts, stretches): while the agent is in a stretch, each of its steps has a line (a
// call; a thought, cut to one line). When the reply lands, the steps fold behind one line ("Worked for 7m 14s · 9
// steps"), a button: a click shows the steps again, and a second click hides them. Each line has its time, at the
// log's right edge, in the browser's own form: the element's data-time, which the stylesheet draws, so a line's text
// is its text alone. A thread with a line from an earlier day names each day once. These lines that are no item (a
// stretch's line, a day's name) stand before an item's element (`extras`).
//
// An answer is Markdown (markdown.ts), drawn block by block. As it streams, a draw changes only the blocks that differ:
// the last one. So text that the person selected higher up stays selected, and a table that they scrolled stays there.

import {
  asked,
  dayName,
  dayStarts,
  emptyLog,
  lastLine,
  reduce,
  role,
  showsWork,
  stretches,
  stretchLine,
  type Log,
  type LogEvent,
  type LogItem,
  type Stretch,
} from "../../contracts/http/agent-log";
import type { FileRef } from "../../shared/attach";
import { fileChip } from "./attach-ui";
import { sendStep, type SendEvent, type SendState } from "./sends";
import { esc } from "../../shared/html";
import { markdown } from "./markdown";

export interface ChatOptions {
  /** The log's element (#agent-log) and its "Jump to latest" button. */
  logEl: HTMLElement;
  jump: HTMLButtonElement;
  /** What a tool call says while it runs, and once done: [doing, done]; others show their name. */
  verbs: Record<string, [string, string]>;
  /** The tooltip on a call an outside agent made (the share button's), as "External agent:". */
  externalTip?: string;
  /** The person's click on a choice button (Approve/Deny/Always allow), for the tool call `id` that waits for it. */
  answer?: (id: string, approve: boolean, choice?: string) => void;
  /** The alt text of a picture a tool returned. */
  imageAlt?: string;
}

export interface Chat {
  /** The transcript as drawn. */
  readonly log: Log;
  /**
   * Draws the whole log again (a tab that just loaded, a reset), at the bottom; a log already drawn the same (as the
   * tab's last page left it) stays as it is, at its scroll place.
   */
  render(): void;
  /** The transcript's markup as drawn, without the messages on their way. */
  drawn(): string;
  /** One event from the agent's host: the transcript and the log follow it. */
  apply(ev: LogEvent): void;
  /** Follow the output (on), or stop (reading back). */
  follow(on: boolean): void;
  /** Keeps the log at the bottom while following. */
  pin(): void;
  /**
   * A message just sent (with what's attached), with the tab's id for it: shown dimmed until the transcript has a
   * message with that id. `resend` sends it again, with the same id (Try again).
   */
  pending(id: string, text: string, files: FileRef[] | undefined, resend: () => void): void;
  /** The message `id` wasn't sent: it says so, with Try again. */
  failed(id: string, reason: string): void;
  /** A message is on its way: sent, and the transcript doesn't have it yet. */
  sending(): boolean;
  /** Drops pending/failed outgoing bubbles when switching to a different thread. */
  clearPending(): void;
}

export function chat(opts: ChatOptions): Chat {
  const { logEl, jump, verbs } = opts;
  const log: Log = emptyLog();
  let els: HTMLElement[] = [];
  /** The answers with more text since they were drawn (drawLater). */
  const later = new Set<number>();
  /** An answer's blocks as drawn, by its element. */
  const blocks = new WeakMap<HTMLElement, string[]>();
  /** The answer that was drawn as the end of a reply that streams (markdown.ts holds back its last marks), or -1. */
  let tail = -1;
  const streams = (i: number) => log.busy && i == log.items.length - 1;

  // A line's time of day, in the browser's own form: "2:03 PM", "14:03". The times make one column, as wide as the
  // widest time of a day in that form (--time-w), each at its right edge.
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  function column() {
    const probe = Object.assign(document.createElement("span"), { className: "msg-time-probe" });
    document.body.append(probe);
    let w = 0;
    for (let h = 0; h < 24; h++) {
      probe.textContent = clock.format(new Date(2026, 0, 1, h, 44));
      w = Math.max(w, probe.getBoundingClientRect().width);
    }
    probe.remove();
    const width = `${Math.ceil(w)}px`;
    if (w && logEl.style.getPropertyValue("--time-w") != width) logEl.style.setProperty("--time-w", width);
  }
  // (A log drawn as the tab's last page left it has that page's width: it stays until the fonts are here.)
  if (!logEl.style.getPropertyValue("--time-w")) column();
  // A font that comes after the lines are drawn makes them taller or shorter: a log at its end stays there.
  const fonts = () => {
    column();
    if (following) pin();
  };
  void document.fonts?.ready.then(fonts);
  document.fonts?.addEventListener("loadingdone", fonts);

  /** The stretches of the agent's work as the log has them now; each item's part in the panel; each step's stretch. */
  let roles: ReturnType<typeof role>[] = [],
    stretchOf: (Stretch | undefined)[] = [];
  /** The stretches that the person opened, each by its first step. A new page, or a new thread, has none open. */
  const open = new Set<number>();
  function plan() {
    roles = log.items.map((_, i) => role(log, i));
    stretchOf = [];
    for (const s of stretches(log)) for (let i = s.from; i < s.to; i++) stretchOf[i] = s;
  }
  /** How item `i` shows: a step shows while its stretch runs, and when its stretch is open (a thought whole, then). */
  function state(i: number): "line" | "hidden" | "step" | "whole" {
    if (roles[i] != "step") return roles[i] == "line" ? "line" : "hidden";
    const s = stretchOf[i]!;
    return s.live ? "step" : open.has(s.from) ? "whole" : "hidden";
  }
  /** Each element's state as drawn. */
  let states: string[] = [];

  /** Draws the answer `i` into `el`: only its blocks from the first that differs from what `el` shows. */
  function answer(el: HTMLElement, i: number) {
    const item = log.items[i];
    const next = item.kind == "assistant" ? markdown(item.text, streams(i)) : [];
    const old = blocks.get(el);
    let same = 0;
    if (!old) el.textContent = "";
    else while (same < old.length && old[same] == next[same]) same++;
    while (el.children.length > same) el.lastElementChild!.remove();
    el.insertAdjacentHTML("beforeend", next.slice(same).join(""));
    blocks.set(el, next);
  }
  /** An answer that was a reply's end as it streamed, and is not now (the reply is whole, or went on): drawn whole. */
  function settle() {
    const end = log.items.length - 1;
    const now = log.busy && log.items[end]?.kind == "assistant" ? end : -1;
    if (tail >= 0 && tail != now && log.items[tail]?.kind == "assistant" && els[tail]) answer(els[tail], tail);
    tail = now;
  }

  /** A message of yours: its text, and what was attached, as chips (thumbnails for images); its time. */
  function userMessage(el: HTMLElement, text: string, files: FileRef[] | undefined, at: number | undefined) {
    if (at != null) el.dataset.time = clock.format(at);
    if (text) el.append(text);
    if (!files?.length) return;
    const list = document.createElement("span");
    list.className = "msg-files";
    for (const f of files) list.append(fileChip(f));
    el.append(list);
  }
  function renderItem(item: LogItem, i: number): HTMLElement {
    const el = document.createElement("div");
    el.className = "msg-" + item.kind;
    const as = (states[i] = state(i));
    if (as != "line") el.classList.add("step");
    el.hidden = as == "hidden";
    if (item.kind == "user") {
      userMessage(el, item.text, item.files, item.at);
      return el;
    }
    // (A call that waits is a card, with no time.)
    if (item.at != null && !(item.kind == "tool" && item.status == "asking")) el.dataset.time = clock.format(item.at);
    if (item.kind == "error") el.textContent = item.text;
    else if (item.kind == "assistant") answer(el, i);
    else if (item.kind == "thinking") {
      // One line while it runs: its last line with text. Under its stretch's line, opened, all of it.
      el.classList.toggle("whole", as == "whole");
      el.append(Object.assign(document.createElement("span"), { textContent: as == "whole" ? item.text.trim() : lastLine(item.text) }));
    } else {
      const [doing, done] = verbs[item.name] ?? [item.name, item.name];
      const what = item.path ? ` <code>${esc(item.path)}</code>` : "";
      // A call from an agent you shared the page with (the share button) says so.
      const via =
        item.via == "external"
          ? `<span class="via" title="${esc(opts.externalTip ?? "An outside agent, working as your agent")}">External agent:</span> `
          : "";
      if (item.status == "asking") {
        // The agent's call waits for the person: what it would do, in the server's words, the call itself, whole, and
        // their answer. The call is the model's text: all of it goes in escaped, and a long argument opens on a click.
        el.classList.add("asking");
        const { says, head, args } = asked(item);
        const lines = args.map(
          (a) =>
            `<div class="arg"><span class="key">${esc(a.key)}:</span> ${
              a.cut == null
                ? esc(a.text)
                : `<details><summary><span class="cut">${esc(a.cut)}… </span><span class="all">Show all ${a.text.length.toLocaleString("en-US")} characters</span><span class="less">Show less</span></summary><div>${esc(a.text)}</div></details>`
            }</div>`
        );
        const hasAlways = !!item.choices?.some((c) => c.kind == "always");
        const acts = item.choices?.length
          ? item.choices
              .map((c, idx) => {
                const ans = c.kind == "deny" ? "deny" : "approve";
                const primary = c.kind == "always" || (!hasAlways && ans == "approve" && idx == item.choices!.length - 1);
                return `<button type="button"${primary ? ' class="run"' : ""} data-answer="${ans}" data-call="${esc(item.id)}" data-choice="${esc(c.id)}">${esc(c.label)}</button>`;
              })
              .join("")
          : `<button type="button" data-answer="deny" data-call="${esc(item.id)}">Deny</button><button type="button" class="run" data-answer="approve" data-call="${esc(item.id)}">Approve</button>`;
        el.innerHTML = `<span>${says ? `Your agent asks to:<span class="detail">${esc(says)}</span>` : "Your agent asks to run:"}<div class="call"><div class="head">${esc(head)}</div>${lines.join("")}</div></span><span class="ask-acts">${acts}</span>`;
      } else {
        el.classList.add(item.status);
        el.innerHTML = `<span>${via}${item.status == "running" ? doing : item.status == "error" ? `${doing} failed:` : done}${what}${item.detail ? `<span class="detail">${esc(item.detail)}</span>` : ""}${item.image ? `<img class="shot" alt="${esc(opts.imageAlt ?? "What the agent saw")}" src="${item.image}">` : ""}</span>`;
      }
    }
    return el;
  }

  // The log follows the agent's output, as a terminal does, until you
  // scroll back to read something; scrolling to the bottom again (or the
  // "Jump to latest" button, or sending a message) picks it back up. It's
  // kept pinned whenever the log's content changes size, not just when an
  // event arrives, so text that wraps later or a screenshot that loads after
  // its event doesn't leave it behind.
  const atBottom = () => logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight <= 8;
  // A log drawn as the last page left it, read back, stays read back: the page says so (data-back:
  // client/inline/agent-toggle.ts). The log's place does not: the page's stylesheet and fonts may come after the
  // drawing and move it, and before the stylesheet a log scrolls nowhere, so it stands at its first line.
  let following = !logEl.hasAttribute("data-back"),
    lastScrollTop = logEl.scrollTop;
  function pin() {
    if (following) logEl.scrollTop = logEl.scrollHeight;
    else if (!atBottom()) jump.hidden = false;
  }
  function follow(on: boolean) {
    following = on;
    if (on) jump.hidden = true;
    pin();
  }
  if (following) pin();
  // A wheel or touch moving up is you reading back: stop following at once,
  // before the next pin can pull you down again.
  logEl.addEventListener(
    "wheel",
    (e) => {
      if (e.deltaY < 0 && logEl.scrollHeight > logEl.clientHeight) following = false;
    },
    { passive: true }
  );
  logEl.addEventListener(
    "touchmove",
    () => {
      if (!atBottom()) following = false;
    },
    { passive: true }
  );
  logEl.addEventListener("keydown", (e) => {
    if (["ArrowUp", "PageUp", "Home"].includes(e.key)) following = false;
  });
  logEl.addEventListener(
    "scroll",
    () => {
      if (atBottom()) follow(true);
      else if (following && logEl.scrollTop < lastScrollTop) following = false; // dragged the scrollbar up
      lastScrollTop = logEl.scrollTop;
    },
    { passive: true }
  );
  new MutationObserver(() => pin()).observe(logEl, { childList: true, subtree: true, characterData: true });
  let prevH = logEl.clientHeight;
  new ResizeObserver(() => {
    const h = logEl.clientHeight;
    if (following) pin();
    else if (prevH > 0 && h < prevH) logEl.scrollTop += prevH - h;
    prevH = h;
  }).observe(logEl);
  logEl.addEventListener("load", () => pin(), true); // screenshots arrive after their event
  jump.addEventListener("click", () => follow(true));
  // Approve or Deny on a call that waits (one listener on the log: a log drawn before this script ran has the buttons too).
  logEl.addEventListener("click", (e) => {
    // A stretch's line: its steps show, or hide again. The person reads here: the log stays where it is.
    const line = (e.target as Element).closest<HTMLButtonElement>("button.msg-worked");
    if (line) {
      const from = Number(line.dataset.from);
      if (!open.delete(from)) open.add(from);
      following = false;
      sync();
      if (atBottom()) follow(true);
      return;
    }
    const b = (e.target as Element).closest<HTMLButtonElement>("button[data-answer]");
    if (!b || !e.isTrusted) return;
    for (const x of b.parentElement!.querySelectorAll("button")) x.disabled = true;
    opts.answer?.(b.dataset.call ?? "", b.dataset.answer == "approve", b.dataset.choice || undefined);
  });

  // "Working…", the log's last line while the agent works with nothing else to show for it.
  const working = Object.assign(document.createElement("div"), { className: "msg-working", textContent: "Working…" });
  /**
   * A message of this tab's is in the transcript, and the agent has not said yet that it works: the server says the
   * two one after the other, and the line stays between them.
   */
  let awaited = false;
  function mark() {
    if (sending() || ((log.busy || awaited) && !showsWork(log))) {
      if (logEl.lastElementChild != working) logEl.append(working);
    } else working.remove();
  }

  /** The lines that are no item: a day's name and a stretch's line, each before the element of item `before`. */
  let extras: { before: number; el: HTMLElement }[] = [];
  function extrasNow(): { before: number; cls: string; text: string; open?: boolean }[] {
    const now = Date.now();
    const out: { before: number; cls: string; text: string; open?: boolean }[] = dayStarts(log, now).map((d) => ({
      before: d.i,
      cls: "msg-day",
      text: dayName(d.day, now),
    }));
    for (const s of new Set(stretchOf)) {
      const text = s && stretchLine(s);
      if (text) out.push({ before: s.from, cls: "msg-worked", text, open: open.has(s.from) });
    }
    // (A day's name stands over the line of a stretch that starts the day.)
    return out.sort((a, b) => a.before - b.before || (a.cls == "msg-day" ? -1 : 1));
  }
  function extraEl(x: { before: number; cls: string; text: string; open?: boolean }): HTMLElement {
    if (x.cls == "msg-day") return Object.assign(document.createElement("div"), { className: x.cls, textContent: x.text });
    const b = Object.assign(document.createElement("button"), { type: "button", className: x.cls, textContent: x.text });
    b.dataset.from = String(x.before);
    b.setAttribute("aria-expanded", String(!!x.open));
    return b;
  }
  /** After a change of the log or of what is open: each step shows as its state says, and the extras are as they must be. */
  function sync(but = -1) {
    for (let j = 0; j < els.length; j++) if (j != but && states[j] != state(j)) draw(j);
    const want = extrasNow();
    // The same lines at the same places: each keeps its element (and the focus on it), with its text as it is now.
    if (want.length == extras.length && want.every((x, k) => x.before == extras[k].before && extras[k].el.classList.contains(x.cls))) {
      want.forEach((x, k) => {
        const el = extras[k].el;
        if (el.textContent != x.text) el.textContent = x.text;
        if (x.cls == "msg-worked" && el.getAttribute("aria-expanded") != String(!!x.open))
          el.setAttribute("aria-expanded", String(!!x.open));
      });
      return;
    }
    for (const x of extras) x.el.remove();
    extras = want.map((x) => ({ before: x.before, el: extraEl(x) }));
    for (const x of extras) els[x.before].before(x.el);
  }

  function render() {
    later.clear();
    // (The conversation as the server has it: it says whether the agent works.)
    awaited = false;
    open.clear();
    plan();
    const next = log.items.map((it, i) => renderItem(it, i));
    const lines = extrasNow().map((x) => ({ before: x.before, el: extraEl(x) }));
    /** The log's elements in their order: each item's, with its extras before it. */
    const all = next.flatMap((el, i) => [...lines.filter((x) => x.before == i).map((x) => x.el), el]);
    const now = ([...logEl.children] as HTMLElement[]).filter((el) => el != working);
    // A message on its way that the transcript has now (its echo came while the socket was down) is done.
    for (const it of log.items) if (it.kind == "user" && it.id) step(it.id, { t: "echo" });
    tail = -1;
    if (!sends.size && now.length == all.length && all.every((el, i) => el.isEqualNode(now[i]))) {
      // Drawn the same already (as the tab's last page left it): its elements stay.
      const at = new Map(all.map((el, i) => [el, now[i]]));
      els = next.map((el) => at.get(el)!);
      extras = lines.map((x) => ({ before: x.before, el: at.get(x.el)! }));
      settle();
      mark();
      return;
    }
    logEl.textContent = "";
    els = next;
    extras = lines;
    settle();
    // Messages on their way (or that weren't sent, with Try again) stay at the end: a reconnect mustn't lose them.
    logEl.append(...all, ...[...sends.values()].map((m) => m.el));
    mark();
    follow(true);
  }

  // A message shows in the log the moment it's sent, dimmed until the host
  // echoes it back as the conversation's (which replaces it). Each is in one
  // state (sends.ts), by the tab's id for it; the transcript's copy has the id.
  const sends = new Map<string, { state: SendState; el: HTMLElement; resend: () => void }>();
  const sending = () => [...sends.values()].some((m) => m.state == "pending");
  function step(id: string, ev: SendEvent) {
    const m = sends.get(id);
    if (!m) return;
    const { state, effect } = sendStep(m.state, ev);
    m.state = state;
    if (state == "echoed" || state == "dropped") sends.delete(id);
    if (effect?.t == "remove") m.el.remove();
    else if (effect?.t == "show-failed") {
      m.el.classList.replace("pending", "failed");
      const note = document.createElement("span");
      note.className = "send-failed";
      note.textContent = `Not sent: ${effect.reason}. `;
      const again = Object.assign(document.createElement("button"), { type: "button", textContent: "Try again" });
      again.addEventListener("click", () => step(id, { t: "retry" }));
      note.append(again);
      m.el.append(note);
      pin();
    } else if (effect?.t == "resend") {
      m.el.querySelector(".send-failed")?.remove();
      m.el.classList.replace("failed", "pending");
      logEl.append(m.el);
      follow(true);
      m.resend();
    }
    mark();
  }
  /** Draws item `i` again, or for the first time (`fresh`). */
  function draw(i: number, fresh = false) {
    if (!fresh && log.items[i].kind == "assistant") return answer(els[i], i);
    const el = renderItem(log.items[i], i);
    if (fresh) logEl.append(el);
    else els[i].replaceWith(el);
    els[i] = el;
  }
  function drawLater() {
    for (const i of later) if (log.items[i] && els[i]) draw(i);
    later.clear();
    pin();
  }
  function apply(ev: LogEvent) {
    // The host's copy of a message sent from this tab takes the place of the dimmed one.
    if (ev.t == "user" && ev.id) {
      awaited ||= sends.has(ev.id);
      step(ev.id, { t: "echo" });
    } else if (ev.t == "busy" || ev.t == "error" || ev.t == "reset") awaited = false;
    const before = log.items.length;
    const i = reduce(log, ev);
    if (ev.t == "reset") {
      for (const id of [...sends.keys()]) step(id, { t: "reset" });
      render();
      return;
    }
    if (i >= 0 && i < before && ev.t == "text" && !document.hidden) {
      // More of an answer that is drawn already: each word comes as an event, and the answer is drawn whole. One draw
      // for each screen frame, with all that came. (A hidden tab has no frames: there, at once.)
      later.add(i);
      if (later.size == 1) requestAnimationFrame(drawLater);
    } else {
      // A new item, a call's change or the turn's end may fold a stretch behind its line, or make an earlier call a step.
      plan();
      if (i >= 0) {
        later.delete(i);
        draw(i, i >= before);
      }
      sync(i);
    }
    settle();
    mark();
    pin();
  }

  function pending(id: string, text: string, files: FileRef[] | undefined, resend: () => void) {
    const el = document.createElement("div");
    el.className = "msg-user pending";
    // (Its time is this tab's until the server's copy comes, with the server's.)
    userMessage(el, text, files, Date.now());
    logEl.append(el);
    sends.set(id, { state: "pending", el, resend });
    mark();
    // Asking something means you want to see the answer.
    follow(true);
  }

  const drawn = () => {
    if (later.size) drawLater();
    const mine = new Set([...els, ...extras.map((x) => x.el)]);
    return ([...logEl.children] as HTMLElement[])
      .filter((el) => mine.has(el))
      .map((el) => el.outerHTML)
      .join("");
  };

  function clearPending() {
    for (const m of sends.values()) m.el.remove();
    sends.clear();
    awaited = false;
  }

  return {
    log,
    render,
    drawn,
    apply,
    follow,
    pin,
    pending,
    failed: (id, reason) => step(id, { t: "fail", reason }),
    sending,
    clearPending,
  };
}
