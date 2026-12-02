// A release's shared parts that are too large for the static files (deploy/deployer/large.ts): a machine's deploy puts
// each one that the instance's bucket lacks there, under the sha-256 of its bytes, and sends none a second time. On
// AWS they go with the static files. (The deployer in the cloud: tests/unit/deploy/deployer-worker.test.ts.)

import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { celldProject } from "../../../deploy/hosts/aws/deployer/celld";
import { uploadLarge } from "../../../deploy/hosts/cloudflare/deployer/cloudflare";
import { Cloudflare } from "../../../deploy/hosts/cloudflare/deployer/cloudflare-api";
import type { Fetch } from "../../../deploy/deployer/http";
import { blobKey, type LargeFile, largeHash, STATIC_MAX } from "../../../deploy/deployer/large";
import type { Release } from "../../../deploy/deployer/release-format";

const SHA = "5".repeat(64);
const BYTES = new Uint8Array([0, 97, 115, 109]);
const FILE: LargeFile = {
  path: `/_erga/shared/${SHA}/compiler.wasm`,
  sha256: SHA,
  size: 28_400_000,
  source: "templates/shared/typst/compiler.wasm",
};

/** Cloudflare's API for one account's buckets: the objects by path, and each call. */
function buckets() {
  const objects = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const fetch: Fetch = async (input, init) => {
    const path = new URL(String(input)).pathname.replace("/client/v4", "");
    calls.push(`${init?.method ?? "GET"} ${path}${new Headers(init?.headers).get("range") ? " (first byte)" : ""}`);
    if (init?.method == "PUT") {
      objects.set(path, new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()));
      return Response.json({ success: true, result: {} });
    }
    const there = objects.get(path);
    return there
      ? new Response(there.subarray(0, 1) as BodyInit, { status: 206 })
      : Response.json({ success: false, errors: [{ code: 10007, message: "not found" }] }, { status: 404 });
  };
  return { objects, calls, cf: new Cloudflare("token", fetch) };
}

test("a static file can be 25 MiB; a shared part's exact build names its sha-256, which is its key in the bucket", () => {
  expect(STATIC_MAX).toBe(26_214_400);
  expect(largeHash(`_erga/shared/${SHA}/compiler.wasm`)).toBe(SHA);
  expect(largeHash(FILE.path)).toBe(SHA);
  for (const not of ["_erga/main-aaaa1111.js", `_erga/shared/${SHA}`, `_erga/shared/abc/x.wasm`, `erga/${SHA}/x.wasm`])
    expect(largeHash(not)).toBeNull();
  expect(blobKey(SHA)).toBe(`blobs/${SHA}`);
});

test("a machine's deploy puts a large shared file in the bucket one time; a file that is there is not sent again", async () => {
  const { objects, calls, cf } = buckets();
  const at = `/accounts/acc/r2/buckets/erga-files/objects/blobs/${SHA}`;
  const up = (large: LargeFile[]) => Effect.runPromise(Effect.result(uploadLarge(cf, "/accounts/acc", "erga-files", large)));
  expect(await up([])).toMatchObject({ _tag: "Success", success: "" });
  expect(calls).toEqual([]);
  expect(await up([{ ...FILE, bytes: BYTES }])).toMatchObject({
    _tag: "Success",
    success: "1 large shared file in the bucket erga-files (1 new)",
  });
  expect(calls).toEqual([`GET ${at} (first byte)`, `PUT ${at}`]);
  expect(objects.get(at)).toEqual(BYTES);
  // The next deploy of a release with the same file: one look, and no bytes sent (nor needed).
  calls.length = 0;
  expect(await up([FILE])).toMatchObject({ _tag: "Success", success: "1 large shared file in the bucket erga-files (0 new)" });
  expect(calls).toEqual([`GET ${at} (first byte)`]);
  // A file that the bucket lacks, in a deploy that has no bytes of it: refused, in words for a person.
  const other = { ...FILE, sha256: "6".repeat(64), source: "templates/shared/typst/renderer.wasm" };
  const refused = await up([other]);
  expect(refused._tag == "Failure" && refused.failure.message).toMatch(
    /templates\/shared\/typst\/renderer\.wasm \(28\.4 MB\).*no bytes of it.*bun erga deploy/
  );
});

test("on AWS a large shared file goes with the static files, when the deploy has its bytes", async () => {
  const release = {
    version: "aaaaaaaaaaaa",
    built: "2026-11-28T00:00:00Z",
    worker: { name: "erga", compatibilityDate: "2026-11-01", env: {} },
    mainModule: "index.js",
    modules: {},
    assets: { "/erga/erga.css": new Uint8Array([1]) },
    migrations: {},
    celld: new Uint8Array([2]),
  } satisfies Release;
  const project = await Effect.runPromise(celldProject({ ...release, large: [{ ...FILE, bytes: BYTES }] }, {}));
  expect(project[`assets${FILE.path}`]).toEqual(BYTES);
  expect(Object.keys(project)).toContain("assets/erga/erga.css");
  const refused = await Effect.runPromise(Effect.result(celldProject({ ...release, large: [FILE] }, {})));
  expect(refused._tag == "Failure" && refused.failure.message).toContain("whose bytes are not in the release");
});
