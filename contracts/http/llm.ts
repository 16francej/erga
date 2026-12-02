// The Document LLM API (/api/llm and /_erga/api/llm on a custom domain), declared once as an Effect HttpApi.
// agents/page-llm.ts implements it; browser code (client/common/page-llm.ts) imports its types only, so none of Effect
// lands in the browser bundle.

import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema } from "effect/http-api";
import { Audited, PAGE_SCRIPT } from "./routes.ts";

/** The API's path on a custom domain. */
export const DOMAIN_LLM_PATH = "/_erga/api/llm";

export const LlmSignInChoice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});

export const LlmMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  content: Schema.String,
});

export const LlmAskBody = Schema.Struct({
  document: Schema.String,
  token: Schema.optional(Schema.String),
  system: Schema.optional(Schema.String),
  messages: Schema.Array(LlmMessage),
  max_tokens: Schema.optional(Schema.Finite),
});
export type LlmAskBody = typeof LlmAskBody.Type;

export const LlmStatusResponse = Schema.Struct({
  on: Schema.Boolean,
  model: Schema.NullOr(Schema.String),
  signedIn: Schema.Boolean,
  providers: Schema.optional(Schema.Array(LlmSignInChoice)),
});
export type LlmStatusResponse = typeof LlmStatusResponse.Type;

export const LlmAskResponse = Schema.Struct({ text: Schema.String });
export type LlmAskResponse = typeof LlmAskResponse.Type;

/** Encodes `{ status, error, code }` as wire `{ error, code }` with HTTP status `status` (no extra field on the wire). */
const llmError = <const S extends number, const C extends readonly ("off" | "limit" | "error")[]>(status: S, codes: C) =>
  Schema.Struct({ error: Schema.String, code: Schema.Literals(codes) }).pipe(
    Schema.decodeTo(
      Schema.Struct({ status: Schema.Literal(status), error: Schema.String, code: Schema.Literals(codes) }),
      SchemaTransformation.transform({
        decode: (w) => ({ status, ...w }),
        encode: ({ error, code }) => ({ error, code }),
      })
    ),
    HttpApiSchema.status(status)
  );

export const LlmBadRequestError = llmError(400, ["error"]);
export const LlmRefusedError = llmError(403, ["off", "error"]);
export const LlmLimitError = llmError(429, ["limit"]);
export const LlmUpstreamError = llmError(502, ["error"]);

export const LlmSignInError = Schema.Struct({
  error: Schema.String,
  code: Schema.Literal("sign_in"),
  providers: Schema.Array(LlmSignInChoice),
}).pipe(HttpApiSchema.status(401));

/** Turns a body that didn't decode into a 400 with `{ error, code: "error" }`. */
export class ExplainLlmBadRequest extends HttpApiMiddleware.Service<ExplainLlmBadRequest>()("erga/ExplainLlmBadRequest", {
  error: LlmBadRequestError,
}) {}

const STATUS_ACTION = "Whether a document's script may call the Document LLM API as its viewer (window.ergaLLM.status)";
const ASK_ACTION = "A document's script calls the Document LLM API as its viewer (window.ergaLLM.ask)";
const ROW = { domain: "none", exempt: PAGE_SCRIPT } as const;

const statusSpec = {
  query: { document: Schema.optional(Schema.String) },
  success: LlmStatusResponse,
};
const askSpec = {
  payload: LlmAskBody,
  success: LlmAskResponse,
  error: [LlmBadRequestError, LlmSignInError, LlmRefusedError, LlmLimitError, LlmUpstreamError] as const,
};

export const PageLlmApi = HttpApi.make("pageLlm")
  .add(
    HttpApiGroup.make("llm")
      .add(HttpApiEndpoint.get("status", "/api/llm", statusSpec).annotate(Audited, { action: STATUS_ACTION, ...ROW }))
      .add(HttpApiEndpoint.post("ask", "/api/llm", askSpec).annotate(Audited, { action: ASK_ACTION, ...ROW }))
      .add(
        HttpApiEndpoint.get("domainStatus", DOMAIN_LLM_PATH, statusSpec).annotate(Audited, {
          action: `${STATUS_ACTION}, on a custom domain`,
          ...ROW,
        })
      )
      .add(
        HttpApiEndpoint.post("domainAsk", DOMAIN_LLM_PATH, askSpec).annotate(Audited, {
          action: `${ASK_ACTION}, on a custom domain`,
          ...ROW,
        })
      )
  )
  .middleware(ExplainLlmBadRequest);
