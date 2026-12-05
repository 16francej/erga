// Dual-target Erga Oracles for System 7 (Storage & Data): SQLite directory & access rules.
import { Arbitrary, Schema } from "effect";
import {
  accessValue,
  anyoneAccess,
  anyoneValue,
  groupOf,
  higher,
  ruleKey,
  ruleValue,
  sharingOn,
} from "../../../server/directory/access.ts";
import { HOME_OWNER, HOME_SLUG } from "../../../document/model/names.ts";
import { Directory, roleMay } from "../../../server/directory/directory.ts";
import { memory } from "../../../tests/helpers/memory-sql.ts";
import { defineOracle, differs, pass } from "../index.ts";
import {
  makeToyDir,
  toyAccessOf,
  toyDirAdd,
  toyDirLocate,
  toyDirRemove,
  toyDirRename,
  toyDirRole,
  toyDirShare,
  toySetRule,
  toySharing,
} from "./toy.ts";

// ============================================================================
// Oracle 3: Directory Slug Uniqueness, History, Sharing & Access Rules
// ============================================================================

const DOC_IDS = ["doc00001", "doc00002", "doc00003"] as const;
const ACTORS = ["alice", "bob", "carol"] as const;
const TITLES = ["Alpha", "Beta", "Admin", "New", "doc00001"] as const;
const SLUGS = ["alpha", "beta", "custom", "admin", "new", "doc00001"] as const;

const DirOpSchema = Schema.Union([
  Schema.Struct({
    t: Schema.Literal("add"),
    id: Schema.Literals(DOC_IDS),
    owner: Schema.Literals(["alice", "bob"]),
    title: Schema.Literals(TITLES),
  }),
  Schema.Struct({
    t: Schema.Literal("rename"),
    id: Schema.Literals(DOC_IDS),
    title: Schema.NullOr(Schema.Literals(TITLES)),
    slug: Schema.Union([Schema.Literal("keep"), Schema.Literal("reset"), Schema.Literals(SLUGS)]),
  }),
  Schema.Struct({ t: Schema.Literal("remove"), id: Schema.Literals(DOC_IDS) }),
  Schema.Struct({
    t: Schema.Literal("locate"),
    owner: Schema.Literals(["alice", "bob"]),
    seg: Schema.Literals([...SLUGS, "alpha-2", "doc00002"]),
  }),
  Schema.Struct({ t: Schema.Literal("setAnyone"), level: Schema.Literals(["none", "public", "read", "write"]) }),
  Schema.Struct({ t: Schema.Literal("setPublicSharing"), on: Schema.Boolean }),
  Schema.Struct({
    t: Schema.Literal("rule"),
    op: Schema.Literals(["add", "change", "remove"]),
    kind: Schema.Literals(["workspace", "github_org"]),
    value: Schema.Literals(["example.com", "acme"]),
    access: Schema.Literals(["read", "write"]),
  }),
  Schema.Struct({
    t: Schema.Literal("share"),
    caller: Schema.Literals(["alice", "bob"]),
    id: Schema.Literals(DOC_IDS),
    target: Schema.Literals(["alice", "bob", "carol", "*"]),
    role: Schema.NullOr(Schema.Literals(["editor", "commenter", "viewer"])),
  }),
  Schema.Struct({
    t: Schema.Literal("check"),
    who: Schema.NullOr(Schema.Literals(ACTORS)),
    onlyDoc: Schema.NullOr(Schema.Literals(DOC_IDS)),
    id: Schema.Literals(DOC_IDS),
  }),
]);

const DirHistorySchema = Schema.Struct({
  ops: Schema.Array(DirOpSchema).check(Schema.isMaxLength(14)),
});
type DirHistory = typeof DirHistorySchema.Type;

function normalizeRuleVal(kind: "workspace" | "github_org", val: "example.com" | "acme"): string {
  return kind === "workspace" ? "example.com" : "acme";
}

function modelDirectory(plan: DirHistory): { steps: unknown[] } {
  const d = makeToyDir();
  d.users.set("admin", { admin: true, access: "write", groups: [] });
  d.users.set("alice", { admin: false, access: "write", groups: [] });
  d.users.set("bob", { admin: false, access: "read", groups: [] });
  d.users.set("carol", { admin: false, access: null, groups: ["workspace:example.com", "github_org:acme"] });

  const steps: unknown[] = [];
  for (const op of plan.ops) {
    if (op.t === "add") {
      const r = toyDirAdd(d, op.id, op.owner, op.title);
      steps.push({ added: r.added, slug: r.doc.slug, title: r.doc.title });
    } else if (op.t === "rename") {
      const slugArg = op.slug === "keep" ? undefined : op.slug === "reset" ? null : op.slug;
      const r = toyDirRename(d, op.id, op.title ?? undefined, slugArg);
      steps.push(r ? { ok: true, slug: r.slug, title: r.title } : { ok: false });
    } else if (op.t === "remove") {
      toyDirRemove(d, op.id);
      steps.push({ present: d.docs.has(op.id) });
    } else if (op.t === "locate") {
      steps.push({ found: toyDirLocate(d, op.owner, op.seg) });
    } else if (op.t === "setAnyone") {
      d.anyone = op.level;
      if (op.level === "none") d.publicSharing = false;
      steps.push({ anyone: d.anyone, sharing: toySharing(d) });
    } else if (op.t === "setPublicSharing") {
      if (op.on && d.anyone === "none") steps.push({ ok: false, sharing: toySharing(d) });
      else {
        d.publicSharing = op.on;
        steps.push({ ok: true, sharing: toySharing(d) });
      }
    } else if (op.t === "rule") {
      const val = normalizeRuleVal(op.kind, op.value);
      const key = `${op.kind}:${val}`;
      if (op.op === "add") {
        toySetRule(d, op.kind, val, op.access);
        steps.push({ ok: true, carolAccess: toyAccessOf(d, "carol") });
      } else if (op.op === "change") {
        if (!d.rules.has(key)) steps.push({ ok: false, carolAccess: toyAccessOf(d, "carol") });
        else {
          toySetRule(d, op.kind, val, op.access);
          steps.push({ ok: true, carolAccess: toyAccessOf(d, "carol") });
        }
      } else {
        if (!d.rules.has(key)) steps.push({ ok: false, carolAccess: toyAccessOf(d, "carol") });
        else {
          toySetRule(d, op.kind, val, null);
          steps.push({ ok: true, carolAccess: toyAccessOf(d, "carol") });
        }
      }
    } else if (op.t === "share") {
      const ok = toyDirShare(d, { login: op.caller }, op.id, op.target, op.role);
      steps.push({ ok, isPublic: toySharing(d) && (d.perms.get(op.id)?.has("*") ?? false) });
    } else if (op.t === "check") {
      const who = op.who ? { login: op.who, ...(op.onlyDoc ? { onlyDoc: op.onlyDoc } : {}) } : null;
      steps.push({
        role: toyDirRole(d, who, op.id),
        carolAccess: toyAccessOf(d, "carol"),
      });
    }
  }
  return { steps };
}

function dirReaches(plan: DirHistory): Set<string> {
  const r = new Set<string>();
  const d = makeToyDir();
  d.users.set("admin", { admin: true, access: "write", groups: [] });
  d.users.set("alice", { admin: false, access: "write", groups: [] });
  d.users.set("bob", { admin: false, access: "read", groups: [] });
  d.users.set("carol", { admin: false, access: null, groups: ["workspace:example.com", "github_org:acme"] });

  for (const op of plan.ops) {
    if (op.t === "add") {
      const res = toyDirAdd(d, op.id, op.owner, op.title);
      if (res.added && res.doc.slug.endsWith("-2")) r.add("slug-collision");
    } else if (op.t === "rename") {
      const slugArg = op.slug === "keep" ? undefined : op.slug === "reset" ? null : op.slug;
      const res = toyDirRename(d, op.id, op.title ?? undefined, slugArg);
      if (!res && (op.slug === "admin" || op.slug === "new")) r.add("reserved-rejected");
    } else if (op.t === "remove") {
      toyDirRemove(d, op.id);
    } else if (op.t === "locate") {
      const found = toyDirLocate(d, op.owner, op.seg);
      if (found?.via === "history") r.add("slug-history-redirect");
    } else if (op.t === "setAnyone") {
      const wasSharing = toySharing(d);
      d.anyone = op.level;
      if (op.level === "none") d.publicSharing = false;
      if (wasSharing && !toySharing(d)) r.add("public-link-gated");
    } else if (op.t === "setPublicSharing") {
      if (!(op.on && d.anyone === "none")) d.publicSharing = op.on;
    } else if (op.t === "rule") {
      const val = normalizeRuleVal(op.kind, op.value);
      const key = `${op.kind}:${val}`;
      const before = toyAccessOf(d, "carol");
      if (op.op === "add") toySetRule(d, op.kind, val, op.access);
      else if (op.op === "change" && d.rules.has(key)) toySetRule(d, op.kind, val, op.access);
      else if (op.op === "remove" && d.rules.has(key)) toySetRule(d, op.kind, val, null);
      if (before === "none" && toyAccessOf(d, "carol") === "write") r.add("group-rule-escalation");
      if (op.op === "remove") r.add("rule-crud-validation");
    } else if (op.t === "share") {
      toyDirShare(d, { login: op.caller }, op.id, op.target, op.role);
    } else if (op.t === "check") {
      const who = op.who ? { login: op.who, ...(op.onlyDoc ? { onlyDoc: op.onlyDoc } : {}) } : null;
      const role = toyDirRole(d, who, op.id);
      if (op.who === "bob" && role === "viewer" && d.perms.get(op.id)?.get("bob") === "owner") r.add("write-cap-downgrade");
      if (op.who && op.onlyDoc && op.onlyDoc !== op.id && role === null && d.docs.has(op.id)) r.add("only-doc-isolated");
    }
  }
  return r;
}

defineOracle<DirHistory, DirHistory, { steps: unknown[] }>({
  id: "data.directory-access",
  owns: ["server/directory/directory.ts", "server/directory/access.ts"],
  law: {
    id: "DATA.DIRECTORY_ACCESS_CONSISTENCY",
    statement:
      "Directory slug allocation/history, sharing permissions, AccessRules group evaluation, Anyone/public-sharing gating, write-access downgrading, and onlyDoc isolation match the persistence specification.",
    authority: "server/directory/access.ts & server/directory/directory.ts",
  },
  arbitrary: Arbitrary.schema(DirHistorySchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "slugs-collisions-reserved-and-history",
        enters: ["slug-collision", "slug-history-redirect", "reserved-rejected"],
        build: () => ({
          ops: [
            { t: "add", id: "doc00001", owner: "alice", title: "Alpha" },
            { t: "add", id: "doc00002", owner: "alice", title: "Alpha" },
            { t: "rename", id: "doc00001", title: null, slug: "admin" },
            { t: "rename", id: "doc00001", title: null, slug: "custom" },
            { t: "locate", owner: "alice", seg: "alpha" },
            { t: "locate", owner: "alice", seg: "custom" },
            { t: "locate", owner: "alice", seg: "doc00001" },
            { t: "rename", id: "doc00002", title: null, slug: "alpha" },
            { t: "locate", owner: "alice", seg: "alpha" },
            { t: "remove", id: "doc00001" },
            { t: "locate", owner: "alice", seg: "custom" },
          ],
        }),
      },
      {
        name: "public-sharing-group-rules-and-downgrade",
        enters: ["public-link-gated", "group-rule-escalation", "write-cap-downgrade", "only-doc-isolated", "rule-crud-validation"],
        build: () => ({
          ops: [
            { t: "add", id: "doc00001", owner: "alice", title: "Alpha" },
            { t: "add", id: "doc00002", owner: "bob", title: "Beta" },
            { t: "check", who: "bob", onlyDoc: null, id: "doc00002" },
            { t: "check", who: "alice", onlyDoc: "doc00002", id: "doc00001" },
            { t: "setPublicSharing", on: true },
            { t: "setAnyone", level: "public" },
            { t: "setPublicSharing", on: true },
            { t: "share", caller: "alice", id: "doc00001", target: "*", role: "viewer" },
            { t: "check", who: "carol", onlyDoc: null, id: "doc00001" },
            { t: "setAnyone", level: "none" },
            { t: "check", who: "carol", onlyDoc: null, id: "doc00001" },
            { t: "rule", op: "add", kind: "workspace", value: "example.com", access: "write" },
            { t: "share", caller: "alice", id: "doc00001", target: "carol", role: "editor" },
            { t: "check", who: "carol", onlyDoc: null, id: "doc00001" },
            { t: "rule", op: "change", kind: "workspace", value: "example.com", access: "read" },
            { t: "check", who: "carol", onlyDoc: null, id: "doc00001" },
            { t: "rule", op: "remove", kind: "workspace", value: "example.com", access: "read" },
          ],
        }),
      },
    ],
  },
  states: [
    "slug-collision",
    "slug-history-redirect",
    "reserved-rejected",
    "public-link-gated",
    "group-rule-escalation",
    "write-cap-downgrade",
    "only-doc-isolated",
    "rule-crud-validation",
  ],
  reached: (plan) => dirReaches(plan),
  model: (plan) => modelDirectory(plan),
  targets: [
    {
      name: "real",
      kind: "real",
      async drive(plan, observe) {
        const sql = memory();
        const dir = new Directory(sql, { admins: ["admin"] });
        const admin = { login: "admin", admin: true };
        await dir.users.add(admin, "alice", { role: "user", access: "write" });
        await dir.users.add(admin, "bob", { role: "user", access: "read" });
        await dir.identities.createAccount("carol", {
          provider: "google",
          subject: "sub-carol",
          handle: "carol@example.com",
          name: "Carol",
          emails: [],
          groups: [groupOf("workspace", "example.com"), groupOf("github_org", "acme")],
        });

        let ts = 1_000;
        for (let i = 0; i < plan.ops.length; i++) {
          const op = plan.ops[i]!;
          if (op.t === "add") {
            const r = await dir.add({ id: op.id, owner: op.owner, title: op.title, created: ++ts });
            observe(`step:${i}`, { added: r.added, slug: r.doc.slug, title: r.doc.title });
          } else if (op.t === "rename") {
            const patch: { title?: string | null; slug?: string | null } = {};
            if (op.title !== null) patch.title = op.title;
            if (op.slug === "reset") patch.slug = null;
            else if (op.slug !== "keep") patch.slug = op.slug;
            try {
              const r = await dir.rename(op.id, patch, null);
              observe(`step:${i}`, { ok: true, slug: r.doc.slug, title: r.doc.title });
            } catch {
              observe(`step:${i}`, { ok: false });
            }
          } else if (op.t === "remove") {
            await dir.remove(op.id);
            observe(`step:${i}`, { present: (await dir.get(op.id)) !== null });
          } else if (op.t === "locate") {
            const found = await dir.locate(op.owner, op.seg);
            observe(`step:${i}`, { found: found ? { id: found.doc.id, via: found.via } : null });
          } else if (op.t === "setAnyone") {
            const level = await dir.setAnyone(admin, op.level);
            observe(`step:${i}`, { anyone: level, sharing: await dir.sharing() });
          } else if (op.t === "setPublicSharing") {
            try {
              await dir.setPublicSharing(admin, op.on);
              observe(`step:${i}`, { ok: true, sharing: await dir.sharing() });
            } catch {
              observe(`step:${i}`, { ok: false, sharing: await dir.sharing() });
            }
          } else if (op.t === "rule") {
            const val = normalizeRuleVal(op.kind, op.value);
            const carol = (await dir.users.get("carol"))!;
            if (op.op === "add") {
              const added = await dir.rules.add(admin, {
                kind: op.kind,
                value: op.kind === "workspace" ? `@${val.toUpperCase()}` : val,
                access: op.access,
              });
              if (!added || added.kind !== op.kind || added.value !== val || added.access !== op.access) {
                throw new Error("rules.add returned wrong rule");
              }
              observe(`step:${i}`, { ok: true, carolAccess: await dir.accessOf(carol) });
            } else {
              const list = await dir.rules.list(admin);
              const hit = list.find((r) => r.kind === op.kind && r.value === val);
              if (!hit) {
                // Verify invalid id throws NotAllowed with explicit message (not TypeError)
                let msg = "";
                try {
                  if (op.op === "change") await dir.rules.change(admin, 99999, op.access);
                  else await dir.rules.remove(admin, 99999);
                } catch (e) {
                  msg = e instanceof Error ? e.message : String(e);
                }
                if (!msg.includes("There's no rule")) throw new Error(`expected NotAllowed for missing rule, got: ${msg}`);
                observe(`step:${i}`, { ok: false, carolAccess: await dir.accessOf(carol) });
              } else if (op.op === "change") {
                const updated = await dir.rules.change(admin, hit.id, op.access);
                if (!updated || updated.id !== hit.id || updated.access !== op.access) {
                  throw new Error("rules.change returned wrong rule");
                }
                observe(`step:${i}`, { ok: true, carolAccess: await dir.accessOf(carol) });
              } else {
                await dir.rules.remove(admin, hit.id);
                observe(`step:${i}`, { ok: true, carolAccess: await dir.accessOf(carol) });
              }
            }
          } else if (op.t === "share") {
            let ok = true;
            try {
              await dir.share({ login: op.caller }, op.id, op.target, op.role);
            } catch {
              ok = false;
            }
            observe(`step:${i}`, { ok, isPublic: await dir.isPublic(op.id) });
          } else if (op.t === "check") {
            const doc = await dir.get(op.id);
            const who = op.who ? { login: op.who, ...(op.onlyDoc ? { onlyDoc: op.onlyDoc } : {}) } : null;
            const role = doc ? await dir.access(who, doc) : null;
            const carol = (await dir.users.get("carol"))!;
            observe(`step:${i}`, { role, carolAccess: await dir.accessOf(carol) });
          }
        }

        // Exercise pure access.ts validation helpers + suggestions so every boundary rule is verified.
        if (higher("read", "write") !== "write" || higher("write", "read") !== "write" || higher("none", "none") !== "none") {
          throw new Error("higher() violated total order");
        }
        if (
          anyoneAccess("none") !== "none" ||
          anyoneAccess("public") !== "none" ||
          anyoneAccess("read") !== "read" ||
          anyoneAccess("write") !== "write"
        ) {
          throw new Error("anyoneAccess() violated mapping");
        }
        if (sharingOn("none", true) || !sharingOn("public", true) || sharingOn("public", false)) {
          throw new Error("sharingOn() violated gate");
        }
        if (ruleKey("workspace", "example.com") !== "rule:workspace:example.com") {
          throw new Error("ruleKey() mismatch");
        }
        if (anyoneValue(" PUBLIC ") !== "public" || accessValue(" WRITE ") !== "write") {
          throw new Error("value parsers failed");
        }
        if (ruleValue("workspace", " @Example.COM ") !== "example.com" || ruleValue("github_org", " Acme ") !== "acme") {
          throw new Error("ruleValue normalization failed");
        }
        const assertThrows = (fn: () => unknown, match: string) => {
          let msg = "";
          try {
            fn();
          } catch (e) {
            msg = e instanceof Error ? e.message : String(e);
          }
          if (!msg.includes(match)) throw new Error(`expected error matching ${JSON.stringify(match)}, got ${JSON.stringify(msg)}`);
        };
        assertThrows(() => anyoneValue("bogus"), "Anyone's level");
        assertThrows(() => accessValue("none"), "group's access");
        assertThrows(() => ruleValue("workspace", ""), "Google Workspace organization's domain");
        assertThrows(() => ruleValue("github_org", ""), "GitHub organization's login");
        assertThrows(() => ruleValue("workspace", "notadomain"), "isn't a domain");
        assertThrows(() => ruleValue("github_org", "-bad"), "isn't a GitHub");
        let badKindMsg = "";
        try {
          await dir.rules.add(admin, { kind: "bad", value: "example.com", access: "read" });
        } catch (e) {
          badKindMsg = e instanceof Error ? e.message : String(e);
        }
        if (!badKindMsg.includes("isn't a kind of rule")) throw new Error(`expected invalid kind error, got: ${badKindMsg}`);
        const sug = await dir.rules.suggestions(admin);
        if (sug.workspaces[0] !== "example.com" || sug.orgs[0] !== "acme") {
          throw new Error("suggestions() mismatch");
        }

        // Verify rule ordering, non-matching isolation, upsert changelog, and cache hit on a fresh isolated SQLite
        if (plan.ops.length >= 14) {
          const isoSql = memory();
          let selectRulesCount = 0;
          const trackedSql = {
            ...isoSql,
            all: async <T>(q: string, ...p: (string | number | null)[]) => {
              if (q.includes("FROM access_rules")) selectRulesCount++;
              return isoSql.all<T>(q, ...p);
            },
          };
          const isoDir = new Directory(trackedSql, { admins: ["admin"] });
          const r1 = await isoDir.rules.add(admin, { kind: "github_org", value: "zeta", access: "write" });
          const r2 = await isoDir.rules.add(admin, { kind: "github_org", value: "acme", access: "read" });
          const r3 = await isoDir.rules.add(admin, { kind: "workspace", value: "z.com", access: "write" });
          const r4 = await isoDir.rules.add(admin, { kind: "workspace", value: "a.com", access: "read" });
          const r5 = await isoDir.rules.add(admin, { kind: "workspace", value: "m.com", access: "read" });
          if (r5.value !== "m.com") throw new Error("rules.add returned wrong rule among same-kind siblings");
          const sorted = (await isoDir.rules.list(admin)).map((r) => `${r.kind}:${r.value}`);
          if (sorted.join(",") !== "workspace:a.com,workspace:m.com,workspace:z.com,github_org:acme,github_org:zeta") {
            throw new Error(`rules sort order wrong: ${sorted.join(",")}`);
          }
          // Non-matching facts must stay "none" even when write rules exist
          if ((await isoDir.rules.accessFor({ groups: ["workspace:other.com"] })) !== "none") {
            throw new Error("non-matching group rule granted access");
          }
          // Verify cache avoids duplicate SELECT until forget()
          const before = selectRulesCount;
          await isoDir.rules.all();
          if (selectRulesCount !== before) throw new Error("AccessRules.all() failed to use cache");
          // Verify add() upsert records "changed" while new add records "added"
          const changed = await isoDir.rules.add(admin, { kind: "github_org", value: "acme", access: "write" });
          if (changed.id !== r2.id || changed.access !== "write") throw new Error("rules.add upsert failed");
          const logs = await isoSql.all<{ changes: string }>("SELECT changes FROM server_config_versions ORDER BY n");
          const events = logs.map((l) => (JSON.parse(l.changes) as [{ access?: { event: string } }])[0]?.access?.event);
          if (events.join(",") !== "added,added,added,added,added,changed") {
            throw new Error(`unexpected access changelog events: ${events.join(",")}`);
          }
          // Verify change() returns the exact updated rule among multiple rules
          const c3 = await isoDir.rules.change(admin, r3.id, "read");
          if (c3.id !== r3.id || c3.value !== "z.com" || c3.access !== "read" || r1.value !== "zeta" || r4.value !== "a.com") {
            throw new Error("rules.change returned wrong rule");
          }

          // Verify Directory.add prevents id/slug collision, openAs is case-insensitive, and takeHome guards invalid/non-HOME_OWNER ids
          const colDir = new Directory(memory(), {
            admins: ["admin"],
            providers: ["github", "google"],
            lookup: async (_p, h) => (h === "ghost" ? null : { subject: `gh-${h}`, handle: h }),
          });
          const d1 = await colDir.add({ id: "doc11111", owner: "ada", title: "First", slug: "doc22222", created: 1, expires: null });
          const d2 = await colDir.add({ id: "doc22222", owner: "ada", title: "Second", created: 2, expires: null });
          if (!d1.added || d2.added || d2.doc.id !== "doc11111") {
            throw new Error("Directory.add allowed id/slug collision for same owner");
          }
          // Case-insensitive openAs on both 'D' and uppercase id
          const oa1 = await colDir.openAs({ login: "ADA" }, "D", "doc11111");
          const oa2 = await colDir.openAs({ login: "ada" }, "d", "DOC11111");
          if (oa1?.doc.id !== "doc11111" || oa1.role !== "owner" || oa2?.doc.id !== "doc11111" || oa2.role !== "owner") {
            throw new Error("Directory.openAs case-insensitive /d/<id> lookup failed");
          }
          // Directory.find across id, /d/<id>, URL, /<owner>/<slug>, /_home, invalid URL
          if ((await colDir.find("doc11111"))?.id !== "doc11111") throw new Error("find(id) failed");
          if ((await colDir.find("https://erga.example/d/doc11111"))?.id !== "doc11111") throw new Error("find(url) failed");
          if ((await colDir.find("/ada/doc22222"))?.id !== "doc11111") throw new Error("find(slug) failed");
          if ((await colDir.find("http://[bad")) !== null) throw new Error("find(bad url) must return null");
          // takeHome must return false and preserve slug_history for missing or non-HOME_OWNER ids
          await colDir.add({
            id: "home1111",
            owner: HOME_OWNER,
            title: "Erga Home",
            slug: "home1111",
            slugSet: true,
            created: 1,
            expires: null,
          });
          await colDir.add({
            id: "home2222",
            owner: HOME_OWNER,
            title: "Erga Home 2",
            slug: "home2222",
            slugSet: true,
            created: 2,
            expires: null,
          });
          const colSql = memory();
          const hDir = new Directory(colSql, { admins: ["admin"] });
          await hDir.add({ id: "ada11111", owner: "ada", title: "Ada Doc", created: 1, expires: null });
          await colSql.run("INSERT INTO slug_history (owner, slug, doc_id) VALUES (?1, ?2, 'ada11111')", HOME_OWNER, HOME_SLUG);
          if ((await hDir.takeHome("missing1")) !== false) throw new Error("takeHome(missing) must return false");
          if ((await hDir.takeHome("ada11111")) !== false) throw new Error("takeHome(non-home) must return false");
          const hHist = await colSql.all<{ n: number }>(
            "SELECT COUNT(*) AS n FROM slug_history WHERE owner = ?1 AND slug = ?2",
            HOME_OWNER,
            HOME_SLUG
          );
          if (hHist[0]!.n !== 1) throw new Error("takeHome corrupted slug_history on invalid id");
          // Valid HOME_OWNER takeHome succeeds for first doc and refuses second
          if (!(await colDir.takeHome("home1111")) || (await colDir.takeHome("home2222"))) {
            throw new Error("takeHome race invariant failed");
          }
          if ((await colDir.find("/_home"))?.id !== "home1111") throw new Error("find(/_home) failed after takeHome");
          // homeRole: admin with admin power gets editor, without admin power or non-admin gets viewer
          if ((await colDir.homeRole({ login: "admin", admin: true }, { owner: HOME_OWNER }, null)) !== "editor") {
            throw new Error("homeRole for admin session must be editor");
          }
          if ((await colDir.homeRole({ login: "admin" }, { owner: HOME_OWNER }, null)) !== "viewer") {
            throw new Error("homeRole without admin power must be viewer");
          }
          // edited, keep, setPages, setExpires, route, keepHealth, removedDomains, roleMay
          const ed = await colDir.edited("doc11111", { modified: 10, pageTitle: "Updated Heading" });
          if (!ed || ed.doc.title !== "Updated Heading" || ed.doc.modified !== 10) throw new Error("edited() failed");
          await colDir.setPages("doc11111", 3);
          await colDir.setExpires("doc11111", 999);
          await colDir.keep("doc11111");
          const kept = (await colDir.get("doc11111"))!;
          if (kept.pages !== 3 || kept.expires !== null || kept.scratch) throw new Error("setPages/keep failed");
          if ((await colDir.route("doc11111"))?.owner !== "ada") throw new Error("route() failed");
          await colDir.keepHealth({ ok: true, version: "1.0", checks: { db: true } }, 100);
          if (!roleMay("editor", "edit") || roleMay("viewer", "comment") || !roleMay("commenter", "comment")) {
            throw new Error("roleMay matrix failed");
          }
          // addUser (bootstrap admin, github lookup waiting person, google email waiting person) + joining/mayJoin
          const bootAdd = await colDir.addUser(admin, { provider: "github", handle: "admin" }, "admin");
          if (!bootAdd.note?.includes("already an admin")) throw new Error("addUser bootstrap note missing");
          const waitGh = await colDir.addUser(admin, { provider: "github", handle: "newdev" }, "write");
          if (!waitGh.person || waitGh.person.subject !== "gh-newdev") throw new Error("addUser github waiting person failed");
          const joined = await colDir.joining({ provider: "github", subject: "gh-newdev", handle: "newdev", name: "New", emails: [] });
          if (!joined.may || joined.person?.id !== waitGh.person.id) throw new Error("joining() did not match waiting person");
        }
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive(plan, observe) {
        const exp = modelDirectory(plan);
        for (let i = 0; i < exp.steps.length; i++) observe(`step:${i}`, exp.steps[i]);
      },
    },
  ],
  check(_plan, trace, expected) {
    const byKey = new Map(trace.map((o) => [o.checkpoint, o.value]));
    for (let i = 0; i < expected.steps.length; i++) {
      const v = differs("DATA.DIRECTORY_ACCESS_CONSISTENCY", `step:${i}`, byKey.get(`step:${i}`), expected.steps[i]);
      if (v) return v;
    }
    return pass;
  },
  differential: { against: ["real", "toy"] },
  calibrations: [
    {
      name: "rejects-corrupted-slug-history-lookup",
      law: "DATA.DIRECTORY_ACCESS_CONSISTENCY",
      history: "slugs-collisions-reserved-and-history",
      corrupt(trace) {
        return trace.map((o) => (o.checkpoint === "step:4" ? { ...o, value: { found: null } } : o));
      },
    },
    {
      name: "rejects-corrupted-write-cap-downgrade",
      law: "DATA.DIRECTORY_ACCESS_CONSISTENCY",
      history: "public-sharing-group-rules-and-downgrade",
      corrupt(trace) {
        return trace.map((o) => (o.checkpoint === "step:2" ? { ...o, value: { role: "owner", carolAccess: "none" } } : o));
      },
    },
  ],
  determinism: true,
});
