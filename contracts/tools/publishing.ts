// Specs and answer Schemas for publishing operations (server/operations/publishing.ts).

import * as Schema from "effect/Schema";
import { DescribedDoc, DOCUMENT, PublishingSchema, str, type ToolSpec } from "./types.ts";

export const PUBLISHING_TOOL_SPECS = {
  set_publishing: {
    name: "set_publishing",
    ui: 'Document settings (the editor), Publishing: "Publish to", and "Show the Erga header bar"',
    label: "Set the document's publishing",
    activity: "setting the document's domain",
    admin: true,
    description: "Sets the document's domain, or none, and the Erga header bar on the published site.",
    parameters: Schema.Struct({
      document: DOCUMENT,
      domain: Schema.optionalKey(str('One of the server\'s domains (ls: publishing.domains); "": not published.')),
      bars: Schema.optionalKey(
        Schema.Boolean.annotate({ description: "The Erga header bar on the published site: only on the Erga domain." })
      ),
      replace: Schema.optionalKey(
        Schema.Boolean.annotate({ description: "Take the domain from the document that has it: only after your user says so." })
      ),
    }),
    result: Schema.Struct({
      document: DescribedDoc,
      publishing: PublishingSchema,
    }),
  },
  publish_document: {
    name: "publish_document",
    ui: "Document settings (the editor), Publishing: Publish",
    label: "Publish the document",
    activity: "publishing the document",
    admin: true,
    description:
      "Puts the document's current version live on its domain: answers when it is live, with each file's live address (live.files).",
    parameters: Schema.Struct({ document: DOCUMENT }),
    result: Schema.Struct({
      document: DescribedDoc,
      publishing: PublishingSchema,
      live: Schema.NullOr(
        Schema.Struct({
          url: Schema.String,
          files: Schema.Record(Schema.String, Schema.String),
        })
      ),
    }),
  },
} as const satisfies Record<string, ToolSpec>;
