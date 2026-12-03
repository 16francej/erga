// The Document LLM API (window.ergaLLM) and Page contract (window.erga) on a published site's pages, which run on the
// domain itself (server/sites/render.ts): window.ergaLLM calls Erga directly for the published document `doc`, with the
// page's `token` (server/sites/llm-token.ts), so a visitor signed out may call it too. On the Erga domain, signing in
// comes back to the document in the viewer (`address`); on a custom domain, Erga's paths are under `base` ("/_erga").

import { makeErgaLLM } from "../../contracts/page/llm";
import { makeErgaPage } from "../../contracts/page/address";
import { llmFetch } from "../common/page-llm";

export default function siteLlm(doc: string, token: string, address: string, base = "", page = "index.html"): void {
  const back = () => (base ? location.pathname + location.search : address) + location.hash;
  window.ergaLLM = makeErgaLLM((op) => llmFetch(doc, op, back(), token, base));
  window.erga = makeErgaPage(
    () => location.origin,
    () => page
  );
}
