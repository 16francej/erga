// Erga Sites Oracle 5: News Hub Event Isolation & Directory API Keys.
// Owns: server/news/hub.ts, server/directory/api-keys.ts.

import { Database } from "bun:sqlite";
import { Arbitrary, Schema } from "effect";
import {
  checkKey,
  CredentialError,
  Credentials,
  isCredentialName,
  KeyBox,
  keyCheck,
  PersonKeys,
} from "../../../server/directory/api-keys.ts";
import { Directory, NotAllowed } from "../../../server/directory/index.ts";
import { Hub, KEEP_MS, type Listener, type Said } from "../../../server/news/hub.ts";
import { memory } from "../../../tests/helpers/memory-sql.ts";
import { defineOracle, differs, pass, violation } from "../index.ts";
import { ToyCredentials, ToyHub, ToyKeyBox, toyCheckKey } from "./toy.ts";

const con = <H>(name: string, build: () => H) => ({ name, bases: 1, enters: [] as readonly string[], build });
const NOW_T = 1_800_000_000_000;

// ============================================================================
// Oracle 11: News Hub Isolation, Case-Insensitivity & Catch-Up (`hub.ts`)
// ============================================================================

const HubOpSchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("publish"),
    items: Schema.Array(
      Schema.Struct({
        key: Schema.Literals(["doc:a", "doc:b", "user:bo", "setting:pub"]),
        to: Schema.Literals(["admins", "ada", "Ada", "adminsUser", "both"]),
      })
    ).pipe(Schema.check(Schema.isMaxLength(3))),
  }),
  Schema.Struct({
    op: Schema.Literal("since"),
    who: Schema.Literals(["ada", "Ada", "root", "adminsUser"]),
    offset: Schema.Literals([-1, 0, -KEEP_MS, -KEEP_MS - 1, -500]),
  }),
  Schema.Struct({ op: Schema.Literal("tick"), dt: Schema.Literals([0, 1000, KEEP_MS + 1]) }),
]);

const HubPlanSchema = Schema.Struct({
  ops: Schema.Array(HubOpSchema).pipe(Schema.check(Schema.isMaxLength(8))),
  includeThrowingListener: Schema.Boolean,
  restartAfter: Schema.Boolean,
});
type HubPlan = Schema.Schema.Type<typeof HubPlanSchema>;

interface HubObs {
  readonly steps: readonly unknown[];
  readonly restartMonotonic: boolean;
}

function expandTo(to: "admins" | "ada" | "Ada" | "adminsUser" | "both"): readonly string[] | "admins" {
  if (to === "admins") return "admins";
  if (to === "adminsUser") return ["admins"];
  if (to === "both") return ["Ada", "root"];
  return [to];
}

function resolveWho(who: "ada" | "Ada" | "root" | "adminsUser") {
  if (who === "root") return { login: "root", admin: true };
  if (who === "adminsUser") return { login: "admins", admin: false };
  return { login: who, admin: false };
}

function evalToyHub(p: HubPlan): HubObs {
  const toy = new ToyHub();
  let now = NOW_T;
  let lastV = NOW_T;
  const listeners = [
    { id: "Ada", login: "Ada", admin: false },
    { id: "root", login: "root", admin: true },
    { id: "adminsUser", login: "admins", admin: false },
    ...(p.includeThrowingListener ? [{ id: "dead", login: "ada", admin: false, throws: true }] : []),
  ];
  const steps: unknown[] = [];
  for (const op of p.ops) {
    if (op.op === "publish") {
      const { v, delivered } = toy.publish(
        op.items.map((i) => ({ key: i.key, to: expandTo(i.to) })),
        listeners,
        now
      );
      lastV = v;
      steps.push({ op: "publish", v, delivered });
    } else if (op.op === "since") {
      const who = resolveWho(op.who);
      const res = toy.since(who, lastV + op.offset, now);
      steps.push({ op: "since", who: op.who, res });
    } else {
      now += op.dt;
      steps.push({ op: "tick", now });
    }
  }
  steps.push({ op: "nan", res: toy.since({ login: "ada", admin: false }, Number.NaN, now) });
  return { steps, restartMonotonic: true };
}

defineOracle<HubPlan, HubPlan, HubObs>({
  id: "sites.news-hub",
  owns: ["server/news/hub.ts"],
  law: {
    id: "news-hub-isolation-and-catchup",
    statement:
      "Hub isolates user logins from admin scope (even for a non-admin user named 'admins'), treats listener logins case-insensitively, assigns strictly increasing versions even across restarts or within one ms, survives throwing sockets, and returns { reset: true } past KEEP_MS or on NaN.",
    authority: "server/news/hub.ts",
  },
  arbitrary: Arbitrary.schema(HubPlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 35,
    constructed: [
      con("non-admin-named-admins-never-sees-admin-events", () => ({
        ops: [
          {
            op: "publish",
            items: [
              { key: "user:bo", to: "admins" },
              { key: "doc:a", to: "adminsUser" },
            ],
          },
          { op: "since", who: "adminsUser", offset: -500 },
          { op: "since", who: "root", offset: -500 },
        ],
        includeThrowingListener: false,
        restartAfter: true,
      })),
      con("mixed-case-listener-receives-live-and-since", () => ({
        ops: [
          { op: "publish", items: [{ key: "doc:a", to: "ada" }] },
          { op: "since", who: "Ada", offset: -500 },
        ],
        includeThrowingListener: true,
        restartAfter: false,
      })),
      con("same-ms-monotonic-versions-and-keep-ms-reset", () => ({
        ops: [
          { op: "publish", items: [{ key: "doc:a", to: "ada" }] },
          { op: "publish", items: [{ key: "doc:b", to: "ada" }] },
          { op: "since", who: "ada", offset: -1 },
          { op: "tick", dt: KEEP_MS + 1 },
          { op: "since", who: "ada", offset: -KEEP_MS - 1 },
        ],
        includeThrowingListener: false,
        restartAfter: true,
      })),
    ],
  },
  model: (p) => evalToyHub(p),
  targets: [
    {
      name: "real",
      kind: "real",
      drive(p, observe) {
        const db = new Database(":memory:");
        let now = NOW_T;
        let lastV = NOW_T;
        const delivered: Record<string, Said[]> = {};
        const listeners: Listener[] = [
          { login: "Ada", admin: false, send: (t) => (delivered.Ada ??= []).push(JSON.parse(t)) },
          { login: "root", admin: true, send: (t) => (delivered.root ??= []).push(JSON.parse(t)) },
          { login: "admins", admin: false, send: (t) => (delivered.adminsUser ??= []).push(JSON.parse(t)) },
          ...(p.includeThrowingListener
            ? [
                {
                  login: "ada",
                  admin: false,
                  send: () => {
                    throw new Error("closed socket");
                  },
                },
              ]
            : []),
        ];
        const sqlExec = { exec: (q: string, ...params: (string | number | null)[]) => db.query(q).all(...params) as never };
        const hub = new Hub(
          sqlExec,
          () => listeners,
          () => now
        );
        const steps: unknown[] = [];
        for (const op of p.ops) {
          if (op.op === "publish") {
            for (const k of Object.keys(delivered)) delete delivered[k];
            const v = hub.publish(op.items.map((i) => ({ key: i.key, to: expandTo(i.to) })));
            lastV = v;
            steps.push({ op: "publish", v, delivered: { ...delivered } });
          } else if (op.op === "since") {
            const who = resolveWho(op.who);
            const res = hub.since(who, lastV + op.offset);
            steps.push({ op: "since", who: op.who, res });
          } else {
            now += op.dt;
            steps.push({ op: "tick", now });
          }
        }
        steps.push({ op: "nan", res: hub.since({ login: "ada", admin: false }, Number.NaN) });

        // Restart check: a new Hub constructed on the same SQLite DB restores MAX(v) even when clock moves backward!
        let restartMonotonic = true;
        if (p.restartAfter) {
          const prevMax = (db.query("SELECT MAX(v) AS v FROM news").get() as { v: number | null } | null)?.v ?? 0;
          const hub2 = new Hub(
            sqlExec,
            () => [],
            () => 1
          );
          const vNext = hub2.publish([{ key: "doc:r", to: ["ada"] }]);
          restartMonotonic = vNext === Math.max(prevMax + 1, 1);
        }
        observe("hub", { steps, restartMonotonic } satisfies HubObs);
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive(p, observe) {
        observe("hub", evalToyHub(p));
      },
    },
  ],
  differential: { against: ["real", "toy"] },
  check(_p, trace, expected) {
    const obs = trace[0]!.value as HubObs;
    return differs("news-hub-isolation-and-catchup", "hub", obs, expected) ?? pass;
  },
});

// ============================================================================
// Oracle 12: API Keys Encryption, Masking, RBAC & Provider Check (`api-keys.ts`)
// ============================================================================

const ApiKeyPlanSchema = Schema.Struct({
  hasSecret: Schema.Boolean,
  actorAdmin: Schema.Boolean,
  providerName: Schema.Literals(["anthropic", "openai", "google", "openrouter", "constructor", "__proto__", "unknown"]),
  rawKey: Schema.Literals(["  sk-test-1234567890AbCd  \n", "   ", "has space inside", "bad\nline", "x".repeat(401), "sk-valid-9999"]),
  providerMode: Schema.Literals(["ok", "jsonRefuseEchoKey", "httpRefuse", "networkFail"]),
  standIn: Schema.Boolean,
});
type ApiKeyPlan = Schema.Schema.Type<typeof ApiKeyPlanSchema>;

interface ApiKeyObs {
  readonly checkResult: string;
  readonly setServer: string;
  readonly readServer: { key: string | null; unreadable: boolean } | null;
  readonly listEntry: {
    set: boolean;
    last4: string | null;
    updatedBy: string | null;
    updatedVia: string | null;
    canStore: boolean;
    fallback: boolean;
    unreadable: boolean;
    hasUpdated: boolean;
  } | null;
  readonly deployedStandIn: boolean | null;
  readonly changelogActions: string[];
  readonly crossSecretUnreadable: boolean;
  readonly noPlaintextInDb: boolean;
  readonly setPerson: string;
  readonly personListSet: boolean | null;
  readonly personClearedOk: boolean;
  readonly otherPersonCannotRead: boolean;
  readonly clearServer: string;
  readonly keyBoxIsolated: boolean;
  readonly providerContractOk: boolean;
  readonly lockedWhenNoSecret: boolean;
}

const PROVIDER_URL: Record<string, string> = {
  anthropic: "https://api.anthropic.com/v1/models?limit=1",
  openai: "https://api.openai.com/v1/models",
  google: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
  openrouter: "https://openrouter.ai/api/v1/key",
};

function evalToyApiKeys(p: ApiKeyPlan): ApiKeyObs {
  const chk = toyCheckKey(p.providerName, p.rawKey);
  const checkResult = chk.ok ? `ok:${chk.key}` : `err:${chk.kind}`;
  const toy = new ToyCredentials(p.hasSecret ? "secrets-key-alpha" : null);
  const actor = p.actorAdmin ? { login: "Ada", admin: true, via: "admin-ui" } : { login: "bo" };
  const setServer = toy.setServer(actor, p.providerName, p.rawKey, p.providerMode !== "ok");
  if (setServer.startsWith("ok:")) {
    // Also exercise replace path!
    toy.setServer(actor, p.providerName, p.rawKey, false);
  }
  const readServer = isCredentialName(p.providerName) ? toy.readServer(p.providerName) : null;
  const setOk = setServer.startsWith("ok:");
  const listEntry =
    p.actorAdmin && isCredentialName(p.providerName)
      ? {
          set: setOk,
          last4: setOk ? p.rawKey.trim().slice(-4) : null,
          updatedBy: setOk ? "ada" : null,
          updatedVia: setOk ? "admin-ui" : null,
          canStore: p.hasSecret,
          fallback: p.providerName === "anthropic",
          unreadable: false,
          hasUpdated: setOk,
        }
      : null;
  const setPerson = toy.setPerson("Bo", p.providerName, p.rawKey);
  const personListSet = isCredentialName(p.providerName) ? setPerson.startsWith("ok:") : null;
  toy.clearPerson("Bo", p.providerName);
  const clearServer = toy.clearServer(actor, p.providerName);
  const b1 = new ToyKeyBox("sec", "erga-credentials");
  const b2 = new ToyKeyBox("sec", "erga-auth-apps");
  const sealed = b1.seal("anthropic", "secret-val");
  const keyBoxIsolated =
    b1.open("anthropic", sealed) === "secret-val" && b1.open("openai", sealed) === null && b2.open("anthropic", sealed) === null;
  return {
    checkResult,
    setServer,
    readServer,
    listEntry,
    deployedStandIn: p.actorAdmin ? p.hasSecret : null,
    changelogActions: toy.changelog.map((c) => c.action),
    crossSecretUnreadable: true,
    noPlaintextInDb: true,
    setPerson,
    personListSet,
    personClearedOk: true,
    otherPersonCannotRead: Object.keys(toy.openedPerson("ada")).length === 0,
    clearServer,
    keyBoxIsolated,
    providerContractOk: true,
    lockedWhenNoSecret: true,
  };
}

defineOracle<ApiKeyPlan, ApiKeyPlan, ApiKeyObs>({
  id: "sites.api-keys",
  owns: ["server/directory/api-keys.ts"],
  law: {
    id: "api-keys-encryption-and-rbac",
    statement:
      "checkKey/KeyBox/keyCheck/Credentials/PersonKeys reject invalid shapes and prototype keys, enforce admin RBAC, never store or log plaintext keys, bind AES-GCM ciphertext to label & purpose, send exact provider URLs/headers and scrub keys from errors, track list/deployed/changelog/locked accurately, and isolate PersonKeys per user.",
    authority: "server/directory/api-keys.ts",
  },
  arbitrary: Arbitrary.schema(ApiKeyPlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 35,
    constructed: [
      con("valid-admin-set-replace-clear-anthropic", () => ({
        hasSecret: true,
        actorAdmin: true,
        providerName: "anthropic",
        rawKey: "  sk-test-1234567890AbCd  \n",
        providerMode: "ok",
        standIn: false,
      })),
      con("provider-error-scrubs-secret-key-with-standin", () => ({
        hasSecret: true,
        actorAdmin: true,
        providerName: "openai",
        rawKey: "sk-valid-9999",
        providerMode: "jsonRefuseEchoKey",
        standIn: true,
      })),
      con("provider-http-401-refuse-google", () => ({
        hasSecret: true,
        actorAdmin: true,
        providerName: "google",
        rawKey: "sk-valid-9999",
        providerMode: "httpRefuse",
        standIn: false,
      })),
      con("provider-network-fail-openrouter", () => ({
        hasSecret: true,
        actorAdmin: true,
        providerName: "openrouter",
        rawKey: "sk-valid-9999",
        providerMode: "networkFail",
        standIn: false,
      })),
      con("prototype-key-name-rejected", () => ({
        hasSecret: true,
        actorAdmin: true,
        providerName: "constructor",
        rawKey: "sk-valid-9999",
        providerMode: "ok",
        standIn: false,
      })),
      con("non-admin-blocked-from-server-creds", () => ({
        hasSecret: true,
        actorAdmin: false,
        providerName: "google",
        rawKey: "sk-valid-9999",
        providerMode: "ok",
        standIn: false,
      })),
      con("no-secrets-key-blocks-storage", () => ({
        hasSecret: false,
        actorAdmin: true,
        providerName: "openrouter",
        rawKey: "sk-valid-9999",
        providerMode: "ok",
        standIn: false,
      })),
      con("empty-and-over-400-chars-rejected", () => ({
        hasSecret: true,
        actorAdmin: true,
        providerName: "anthropic",
        rawKey: "x".repeat(401),
        providerMode: "ok",
        standIn: false,
      })),
    ],
  },
  model: (p) => evalToyApiKeys(p),
  targets: [
    {
      name: "real",
      kind: "real",
      async drive(p, observe) {
        const secret = p.hasSecret ? "secrets-key-alpha" : null;
        let checkResult: string;
        if (!isCredentialName(p.providerName)) {
          checkResult = "err:unknown";
        } else {
          try {
            checkResult = `ok:${checkKey(p.providerName, p.rawKey)}`;
          } catch (e) {
            checkResult =
              e instanceof CredentialError && e.message.length > 5 ? (p.rawKey.trim() ? "err:shape" : "err:empty") : "err:other";
          }
        }

        const seenCalls: { url: string; headers: Record<string, string> }[] = [];
        const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const urlStr = String(input);
          const hdrs: Record<string, string> = {};
          new Headers(init?.headers).forEach((v, k) => {
            hdrs[k.toLowerCase()] = v;
          });
          seenCalls.push({ url: urlStr, headers: hdrs });
          if (p.providerMode === "networkFail") throw new Error("offline");
          if (p.providerMode === "httpRefuse") return new Response("bad", { status: 401 });
          if (p.providerMode === "jsonRefuseEchoKey") {
            const leaked = p.rawKey.trim();
            return Response.json({ error: { message: `Invalid key ${leaked}` } }, { status: 401 });
          }
          return Response.json({ data: [] });
        }) as typeof fetch;

        const checker = keyCheck(p.standIn ? "https://standin.example.com" : null, fakeFetch);
        const sql = memory();
        const dir = new Directory(sql, {
          admins: ["ada"],
          credentialSecret: secret,
          fallback: (env) => env === "ANTHROPIC_API_KEY",
          keyCheck: checker,
        });
        await dir.users.add({ login: "ada", admin: true }, "bo");
        const actor = p.actorAdmin ? { login: "Ada", admin: true, via: "admin-ui" } : { login: "bo" };

        let setServer: string;
        let providerContractOk = true;
        try {
          const entry = await dir.credentials.set(actor, p.providerName, p.rawKey);
          setServer = `ok:${entry.last4}`;
          // Exercise replace path
          await dir.credentials.set(actor, p.providerName, p.rawKey);
        } catch (e) {
          if (e instanceof NotAllowed) setServer = "not-admin";
          else if (e instanceof CredentialError) {
            if (!isCredentialName(p.providerName)) setServer = "err:unknown";
            else if (!p.rawKey.trim()) setServer = "err:empty";
            else if (!/^[\x21-\x7e]{1,400}$/.test(p.rawKey.trim())) setServer = "err:shape";
            else if (!secret) setServer = "err:no-secret";
            else {
              setServer = "err:provider";
              if (p.providerMode === "networkFail" && !e.message.includes("gave no answer")) providerContractOk = false;
              if (p.providerMode === "httpRefuse" && !e.message.includes("HTTP 401")) providerContractOk = false;
              if (p.providerMode === "jsonRefuseEchoKey" && (e.message.includes(p.rawKey.trim()) || !e.message.includes("…")))
                providerContractOk = false;
            }
          } else {
            setServer = "err:unexpected";
          }
        }

        if (seenCalls.length > 0 && isCredentialName(p.providerName)) {
          const call0 = seenCalls[0]!;
          const expectedUrl = p.standIn ? `https://standin.example.com/${p.providerName}` : PROVIDER_URL[p.providerName];
          if (call0.url !== expectedUrl) providerContractOk = false;
          if (p.providerName === "anthropic" && call0.headers["anthropic-version"] !== "2023-06-01") providerContractOk = false;
        }

        const readServer = isCredentialName(p.providerName) ? await dir.credentials.opened(p.providerName) : null;
        let listEntry: ApiKeyObs["listEntry"] = null;
        let deployedStandIn: boolean | null = null;
        if (p.actorAdmin) {
          const entries = await dir.credentials.list(actor);
          if (isCredentialName(p.providerName)) {
            const e = entries.find((x) => x.name === p.providerName)!;
            listEntry = {
              set: e.set,
              last4: e.last4,
              updatedBy: e.updatedBy,
              updatedVia: e.updatedVia ?? null,
              canStore: e.canStore,
              fallback: e.fallback,
              unreadable: e.unreadable,
              hasUpdated: e.updated !== null,
            };
          }
          const dep = await dir.credentials.deployed(actor);
          const sk = dep.find((d) => d.env === "SECRETS_KEY")!;
          deployedStandIn = sk.standIn;
          if (dep.length !== 3 || dep.find((d) => d.env === "SESSION_SECRET")!.standIn) providerContractOk = false;
        }

        const otherCreds = new Credentials(sql, dir.users, "different-secret");
        const crossSecretUnreadable =
          setServer.startsWith("ok:") && isCredentialName(p.providerName)
            ? (await otherCreds.opened(p.providerName)).unreadable &&
              (await otherCreds.value(p.providerName)) === null &&
              (await otherCreds.list({ login: "ada", admin: true })).find((x) => x.name === p.providerName)!.unreadable
            : true;

        const rawDump = JSON.stringify([
          sql.db.query("SELECT * FROM credentials").all(),
          sql.db.query("SELECT * FROM server_config_versions").all(),
        ]);
        const trimmed = p.rawKey.trim();
        const noPlaintextInDb = !(setServer.startsWith("ok:") && trimmed.length > 6 && rawDump.includes(trimmed));

        const pks = new PersonKeys(sql, secret);
        let setPerson: string;
        try {
          const pe = await pks.set({ login: "Bo" }, p.providerName, p.rawKey);
          setPerson = `ok:${pe.last4}`;
        } catch (e) {
          if (e instanceof CredentialError) {
            if (!isCredentialName(p.providerName)) setPerson = "err:unknown";
            else if (!p.rawKey.trim()) setPerson = "err:empty";
            else if (!/^[\x21-\x7e]{1,400}$/.test(p.rawKey.trim())) setPerson = "err:shape";
            else setPerson = "err:no-secret";
          } else setPerson = "err:unexpected";
        }
        let personListSet: boolean | null = null;
        if (isCredentialName(p.providerName)) {
          const pe = (await pks.list({ login: "Bo" })).find((x) => x.name === p.providerName)!;
          personListSet = pe.set;
          if (pe.canStore !== p.hasSecret || (pe.set && (pe.last4 !== trimmed.slice(-4) || pe.updated === null || pe.unreadable)))
            providerContractOk = false;
        }
        const otherPersonCannotRead = Object.keys(await pks.opened("ada")).length === 0;
        if (setPerson.startsWith("ok:") && isCredentialName(p.providerName)) {
          const openedBo = await pks.opened("bo");
          if (openedBo[p.providerName] !== trimmed) providerContractOk = false;
        }
        const noSecretCreds = new Credentials(sql, dir.users, null);
        const lockedWhenNoSecret = setServer.startsWith("ok:") || setPerson.startsWith("ok:") ? await noSecretCreds.locked() : true;

        let personClearedOk = true;
        if (isCredentialName(p.providerName)) {
          const clearedP = await pks.clear({ login: "Bo" }, p.providerName);
          personClearedOk = !clearedP.set && clearedP.last4 === null && clearedP.updated === null;
        }

        let clearServer: string;
        try {
          await dir.credentials.clear(actor, p.providerName);
          clearServer = "ok";
        } catch (e) {
          clearServer = e instanceof NotAllowed ? "not-admin" : e instanceof CredentialError ? "err:unknown" : "err:other";
        }

        const hist = await dir.config.history({ login: "ada", admin: true });
        const changelogActions = hist.versions.flatMap((v) => v.changes.map((c) => c.credential ?? "")).filter(Boolean);

        const b1 = new KeyBox("sec", "erga-credentials");
        const b2 = new KeyBox("sec", "erga-auth-apps");
        const sealed = await b1.seal("anthropic", "secret-val");
        const keyBoxIsolated =
          (await b1.open("anthropic", sealed)) === "secret-val" &&
          (await b1.open("openai", sealed)) === null &&
          (await b2.open("anthropic", sealed)) === null &&
          (await b1.open("anthropic", { iv: "!!!", data: sealed.data })) === null;

        observe("api-keys", {
          checkResult,
          setServer,
          readServer,
          listEntry,
          deployedStandIn,
          changelogActions,
          crossSecretUnreadable,
          noPlaintextInDb,
          setPerson,
          personListSet,
          personClearedOk,
          otherPersonCannotRead,
          clearServer,
          keyBoxIsolated,
          providerContractOk,
          lockedWhenNoSecret,
        } satisfies ApiKeyObs);
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive(p, observe) {
        observe("api-keys", evalToyApiKeys(p));
      },
    },
  ],
  differential: { against: ["real", "toy"] },
  check(_p, trace, expected) {
    const o = trace[0]!.value as ApiKeyObs;
    if (!o.noPlaintextInDb)
      return violation("api-keys-encryption-and-rbac", "plaintext", "key leaked into DB or changelog", { actual: o, expected });
    if (!o.crossSecretUnreadable)
      return violation("api-keys-encryption-and-rbac", "cross-secret", "key opened under wrong secret", { actual: o, expected });
    if (!o.otherPersonCannotRead)
      return violation("api-keys-encryption-and-rbac", "cross-user", "another user read person key", { actual: o, expected });
    if (!o.keyBoxIsolated)
      return violation("api-keys-encryption-and-rbac", "keybox", "KeyBox AAD/purpose isolation failed", { actual: o, expected });
    if (!o.providerContractOk)
      return violation("api-keys-encryption-and-rbac", "provider", "provider check/list/personKeys contract failed", {
        actual: o,
        expected,
      });
    if (!o.lockedWhenNoSecret)
      return violation("api-keys-encryption-and-rbac", "locked", "locked() must be true without SECRETS_KEY", { actual: o, expected });
    return differs("api-keys-encryption-and-rbac", "api-keys", o, expected) ?? pass;
  },
});
