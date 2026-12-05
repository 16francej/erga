// Tiny deterministic zero-dependency fake DOM for client & page-runtime oracles.

export class MiniNode {
  parentNode: MiniEl | null = null;
  childNodes: MiniNode[] = [];
  constructor(
    readonly nodeType: number,
    readonly nodeName: string
  ) {}
  get parentElement(): MiniEl | null {
    return this.parentNode;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
  }
  get textContent(): string {
    return this.nodeType === 3 ? (this as unknown as MiniText).nodeValue : this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    if (this.nodeType === 3) (this as unknown as MiniText).nodeValue = v;
    else {
      this.childNodes = [];
      if (v) this.appendChild(new MiniText(v));
    }
  }
  appendChild<T extends MiniNode>(n: T): T {
    return this.insertBefore(n, null);
  }
  insertBefore<T extends MiniNode>(n: T, before: MiniNode | null): T {
    if (n.parentNode) n.parentNode.removeChild(n);
    n.parentNode = this as unknown as MiniEl;
    const i = before ? this.childNodes.indexOf(before) : -1;
    if (i < 0) this.childNodes.push(n);
    else this.childNodes.splice(i, 0, n);
    return n;
  }
  removeChild<T extends MiniNode>(n: T): T {
    const i = this.childNodes.indexOf(n);
    if (i >= 0) {
      this.childNodes.splice(i, 1);
      n.parentNode = null;
    }
    return n;
  }
  replaceChild<T extends MiniNode>(fresh: MiniNode, old: T): T {
    const i = this.childNodes.indexOf(old);
    if (i >= 0) {
      if (fresh.parentNode) fresh.parentNode.removeChild(fresh);
      fresh.parentNode = this as unknown as MiniEl;
      old.parentNode = null;
      this.childNodes[i] = fresh;
    }
    return old;
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  append(...ns: MiniNode[]): void {
    for (const n of ns) this.appendChild(n);
  }
}

export class MiniText extends MiniNode {
  nodeValue: string;
  constructor(v: string) {
    super(3, "#text");
    this.nodeValue = v;
  }
}

export class MiniEl extends MiniNode {
  readonly localName: string;
  private attrs = new Map<string, string>();
  shadowRoot: MiniEl | null = null;
  style: { cssText: string; setProperty(k: string, v: string): void; [k: string]: unknown } = {
    cssText: "",
    setProperty(k: string, v: string) {
      this[k] = v;
    },
  };
  dataset: Record<string, string> = {};
  hidden = false;
  offsetWidth = 200;
  offsetHeight = 100;
  private classes = new Set<string>();
  classList = {
    toggle: (c: string, f?: boolean) => (f ? this.classes.add(c) : this.classes.delete(c)),
    contains: (c: string) => this.classes.has(c),
  };
  private listeners = new Map<string, { fn: (e: unknown) => void; once?: boolean }[]>();
  onclick: ((e: unknown) => void) | null = null;

  constructor(tag: string, initAttrs?: Record<string, string>, children?: MiniNode[]) {
    super(1, tag.toUpperCase());
    this.localName = tag.toLowerCase();
    if (initAttrs) for (const [k, v] of Object.entries(initAttrs)) this.attrs.set(k, v);
    if (children) for (const c of children) this.appendChild(c);
  }
  get id(): string {
    return this.attrs.get("id") ?? "";
  }
  set id(v: string) {
    this.attrs.set("id", v);
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(v: string) {
    this.attrs.set("class", v);
  }
  get src(): string {
    return this.attrs.get("src") ?? "";
  }
  get currentSrc(): string {
    return this.src;
  }
  get href(): string {
    return this.attrs.get("href") ?? "";
  }
  get isConnected(): boolean {
    let cur: MiniNode | null = this;
    while (cur) {
      if (cur.nodeType === 1 && (cur as MiniEl).localName === "html") return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get children(): MiniEl[] {
    return this.childNodes.filter((n): n is MiniEl => n.nodeType === 1);
  }
  get attributes(): { name: string; value: string }[] {
    return [...this.attrs.entries()].map(([name, value]) => ({ name, value }));
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  get innerHTML(): string {
    return this.childNodes.map((c) => (c.nodeType === 3 ? (c as MiniText).nodeValue : (c as MiniEl).outerHTML)).join("");
  }
  set innerHTML(v: string) {
    this.childNodes = [];
    if (v.includes('class="c"')) {
      this.appendChild(new MiniEl("style"));
      this.appendChild(new MiniEl("div", { class: "c" }));
    } else if (v) this.appendChild(new MiniText(v));
  }
  get outerHTML(): string {
    const a = [...this.attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join("");
    return `<${this.localName}${a}>${this.innerHTML}</${this.localName}>`;
  }
  getBoundingClientRect() {
    return { left: 10, top: 20, width: this.offsetWidth, height: this.offsetHeight };
  }
  attachShadow(): MiniEl {
    this.shadowRoot = new MiniEl("shadow");
    return this.shadowRoot;
  }
  addEventListener(type: string, fn: (e: unknown) => void, opts?: { once?: boolean }) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), { fn, once: opts?.once }]);
  }
  dispatch(type: string, ev: unknown = {}) {
    const list = [...(this.listeners.get(type) ?? [])];
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((x) => !x.once)
    );
    for (const l of list) l.fn(ev);
  }
  querySelectorAll(sel: string): MiniEl[] {
    const out: MiniEl[] = [];
    const parts = sel.split(",").map((s) => s.trim());
    const matches = (el: MiniEl) =>
      parts.some((p) => {
        if (p === ".c") return el.className.split(/\s+/).includes("c");
        if (p === "base:not([data-erga])") return el.localName === "base" && !el.hasAttribute("data-erga");
        if (p === "a[href]") return el.localName === "a" && el.hasAttribute("href");
        return el.localName === p;
      });
    const walk = (n: MiniEl) => {
      for (const c of n.children) {
        if (matches(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): MiniEl | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  cloneDeep(): MiniEl {
    const copy = new MiniEl(this.localName, Object.fromEntries(this.attrs.entries()));
    for (const c of this.childNodes) {
      if (c.nodeType === 3) copy.appendChild(new MiniText((c as MiniText).nodeValue));
      else copy.appendChild((c as MiniEl).cloneDeep());
    }
    return copy;
  }
}

export function makeMiniDoc(headKids: MiniEl[], bodyKids: MiniNode[], title = "Doc") {
  const html = new MiniEl("html");
  const head = new MiniEl("head", {}, headKids);
  const body = new MiniEl("body", {}, bodyKids);
  html.append(head, body);
  return {
    documentElement: html,
    head,
    body,
    title,
    adoptedStyleSheets: [] as unknown[],
    createElement: (tag: string) => new MiniEl(tag),
    importNode: (n: MiniNode) => (n.nodeType === 3 ? new MiniText((n as MiniText).nodeValue) : (n as MiniEl).cloneDeep()),
    querySelectorAll: (sel: string) => html.querySelectorAll(sel),
    querySelector: (sel: string) => html.querySelector(sel),
    getElementById: (id: string) => {
      const walk = (el: MiniEl): MiniEl | null => {
        if (el.id === id) return el;
        for (const c of el.children) {
          const r = walk(c);
          if (r) return r;
        }
        return null;
      };
      return walk(html);
    },
  };
}
