// All HTTP wire contracts in one place: Effect HttpApi declarations (DocumentApi, AgentApi, PageLlmApi, NewsRowsApi,
// DeployViewApi, HealthApi, ReleaseApi), route audit metadata (routes.ts), and the plain-TS agent log types
// (agent-log.ts). Browser code imports types only (except agent-log.ts, which has no Effect).

import type { HttpApi } from "effect/http-api";
import { AgentApi } from "./agent.ts";
import { Api as DocumentApi } from "./document.ts";
import { PageLlmApi } from "./llm.ts";
import { DeployViewApi, HealthApi, NewsRowsApi, ReleaseApi } from "./server.ts";

export * from "./routes.ts";
export * from "./agent-log.ts";
export * from "./agent.ts";
export * from "./llm.ts";
export * from "./server.ts";
export {
  ACTIONS as DOCUMENT_ACTIONS,
  Api as DocumentApi,
  BadRequest,
  DOC_HEADERS,
  DocInfo,
  DocName,
  ExplainBadRequests,
  NoSuchOperation,
  OperationFailed,
  Person,
  PersonFromRequest,
  type Hello,
} from "./document.ts";

/** Every HttpApi in the codebase and its mount prefix, for the route audit (tests/rules/agent-actions.test.ts) and route discovery. */
export const HTTP_APIS: readonly { readonly api: HttpApi.Constraint; readonly prefix: string }[] = [
  { api: DocumentApi, prefix: "/d/<id>" },
  { api: AgentApi, prefix: "" },
  { api: PageLlmApi, prefix: "" },
  { api: NewsRowsApi, prefix: "" },
  { api: DeployViewApi, prefix: "" },
  { api: HealthApi, prefix: "" },
  { api: ReleaseApi, prefix: "" },
];
