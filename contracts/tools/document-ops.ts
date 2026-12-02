// Specs and answer Schemas for document-host operations (document/api/operations.ts and document/api/page-operations.ts).
// Every document-host operation returns ToolContent[].

import * as Schema from "effect/Schema";
import { CONSOLE_LEVELS } from "../../shared/live-page.ts";
import { type DocumentToolSpec, EDITS, ToolContentList } from "./types.ts";

const MAX_LINES = 2000;
const STEP_WORDS = 'A presentation step to show first, e.g. "3.2".';
const MODIFIERS = ["shift", "alt", "ctrl", "meta"] as const;

const FRAME = Schema.optionalKey(
  Schema.String.annotate({
    description: "Live page: an iframe's selector or name.",
  })
);

const RENDER = {
  width: Schema.optionalKey(Schema.Finite),
  height: Schema.optionalKey(Schema.Finite),
  color_scheme: Schema.optionalKey(Schema.Literals(["light", "dark"])),
  editor: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Opened in the editor (?edit), with its controls, not in the viewer." })
  ),
};

const TIME_FIELDS = {
  at_ms: Schema.optionalKey(
    Schema.Finite.annotate({
      description:
        "ms after the step or load. Default: 1000 after a step; after the load, 600 for a picture and 0 for code (give more for a page that draws itself late).",
    })
  ),
  frames: Schema.optionalKey(
    Schema.Array(Schema.Finite).annotate({
      description: "Several at_ms times, for a transition.",
    })
  ),
};

const PREVIEW = {
  edits: Schema.optionalKey(
    EDITS.annotate({ description: "A preview: edits as the edit tool takes them, on a copy, for this render only." })
  ),
  path: Schema.optionalKey(Schema.String.annotate({ description: 'Another page, e.g. "notes.html".' })),
};

export const DOCUMENT_HOST_TOOL_SPECS = {
  read: {
    name: "read",
    activity: "reading",
    description: "Reads a file: text or an image.",
    parameters: Schema.Struct({
      path: Schema.String.annotate({
        description: `The file (text: ${MAX_LINES} lines at most); or a glob ("*.html"): each text file it matches, one after another.`,
      }),
      offset: Schema.optionalKey(Schema.Finite),
      limit: Schema.optionalKey(Schema.Finite),
      selector: Schema.optionalKey(
        Schema.String.annotate({
          description: 'Only this element, e.g. "svg g#logo".',
        })
      ),
      css_rule: Schema.optionalKey(Schema.String.annotate({ description: 'Only this CSS rule, e.g. ".legible h2".' })),
      version: Schema.optionalKey(Schema.String.annotate({ description: "As in this version." })),
    }),
    result: ToolContentList,
  },
  edit: {
    name: "edit",
    activity: "editing",
    changes: true,
    description: "Replaces text, an element or a CSS rule in a file.",
    parameters: Schema.Struct({
      path: Schema.String.annotate({
        description: 'The file; or a glob ("**/*.html"): each oldText, everywhere in each file it matches',
      }),
      edits: EDITS.annotate({
        description: "Replacements, all at once, each unique unless replaceAll",
      }),
    }),
    result: ToolContentList,
  },
  document_api: {
    name: "document_api",
    activity: "reading the page's edits",
    description: "Lists a page's own edits: use them first for its text.",
    parameters: Schema.Struct({
      path: Schema.optionalKey(
        Schema.String.annotate({
          description: 'The page (default "index.html")',
        })
      ),
    }),
    result: ToolContentList,
  },
  call_edit: {
    name: "call_edit",
    activity: "editing",
    changes: true,
    description: "Runs one of a page's edits (document_api).",
    parameters: Schema.Struct({
      path: Schema.optionalKey(Schema.String.annotate({ description: 'The page (default "index.html")' })),
      edit: Schema.String.annotate({ description: 'The edit\'s name, e.g. "replace_text".' }),
      input: Schema.Record(Schema.String, Schema.Unknown).annotate({
        description: "Its input, as its schema says.",
      }),
    }),
    result: ToolContentList,
  },
  write: {
    name: "write",
    activity: "writing",
    changes: true,
    description: "Writes one file: text (only the differences apply), or bytes.",
    parameters: Schema.Struct({
      path: Schema.String,
      content: Schema.optionalKey(Schema.String),
      content_base64: Schema.optionalKey(Schema.String),
    }),
    result: ToolContentList,
  },
  grep: {
    name: "grep",
    activity: "searching",
    description: "Searches the text files for a regex.",
    parameters: Schema.Struct({
      pattern: Schema.String.annotate({
        description: "A regex, or text with literal.",
      }),
      glob: Schema.optionalKey(Schema.String.annotate({ description: 'Only matching paths, e.g. "**/*.css".' })),
      ignoreCase: Schema.optionalKey(Schema.Boolean),
      literal: Schema.optionalKey(Schema.Boolean),
    }),
    result: ToolContentList,
  },
  view_page: {
    name: "view_page",
    activity: "looking at the page",
    description: "Pictures of the page, with its script errors.",
    parameters: Schema.Struct({
      selector: Schema.optionalKey(
        Schema.Union([Schema.String, Schema.Array(Schema.String)]).annotate({
          description: "Elements to picture: one picture each.",
        })
      ),
      full_page: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "Not only the top screenful: the page's top 4000 px, a tall page in parts.",
        })
      ),
      ...RENDER,
      step: Schema.optionalKey(
        Schema.Union([Schema.String, Schema.Finite, Schema.Array(Schema.Union([Schema.String, Schema.Finite]))]).annotate({
          description: `${STEP_WORDS} A list: one picture each.`,
        })
      ),
      ...TIME_FIELDS,
      ...PREVIEW,
    }),
    result: ToolContentList,
  },
  eval_in_page: {
    name: "eval_in_page",
    activity: "running code in the page",
    description: "Runs JavaScript in a copy of the page.",
    parameters: Schema.Struct({
      expression: Schema.String.annotate({
        description: "JavaScript; await works, statements need a return.",
      }),
      live: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "In the user's open page instead, only when they ask.",
        })
      ),
      frame: FRAME,
      shell: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "In Erga's viewer around the page (its window; the page is in iframe#frame), not in the page.",
        })
      ),
      ...RENDER,
      timeout: Schema.optionalKey(Schema.Finite),
      step: Schema.optionalKey(Schema.Union([Schema.String, Schema.Finite]).annotate({ description: STEP_WORDS })),
      ...TIME_FIELDS,
      ...PREVIEW,
    }),
    result: ToolContentList,
  },
  page_log: {
    name: "page_log",
    activity: "reading the live page",
    description: "The user's open page: its console, requests, events, frames.",
    parameters: Schema.Struct({
      kind: Schema.Literals(["console", "network", "events", "frames"]).annotate({
        description: "console: also each problem the editor shows the user; events: pointer and key events; frames: each frame's sandbox.",
      }),
      level: Schema.optionalKey(Schema.Array(Schema.Literals(CONSOLE_LEVELS))),
      pattern: Schema.optionalKey(
        Schema.String.annotate({
          description: "Only what matches.",
        })
      ),
      failed: Schema.optionalKey(Schema.Boolean),
      since: Schema.optionalKey(Schema.String.annotate({ description: 'Since then: a time, or "5m" ago.' })),
      limit: Schema.optionalKey(Schema.Finite),
      frame: FRAME,
    }),
    result: ToolContentList,
  },
  page_input: {
    name: "page_input",
    activity: "acting on the page",
    description: "Clicks or presses a key in the user's open page, when they ask.",
    parameters: Schema.Struct({
      selector: Schema.optionalKey(
        Schema.String.annotate({
          description: "CSS selector: the element to click at its center, or to send the key to (default: the focus).",
        })
      ),
      x: Schema.optionalKey(Schema.Finite.annotate({ description: "Or click at x, y (CSS px)." })),
      y: Schema.optionalKey(Schema.Finite),
      key: Schema.optionalKey(Schema.String.annotate({ description: 'A key instead, e.g. "Enter".' })),
      modifiers: Schema.optionalKey(Schema.Array(Schema.Literals(MODIFIERS))),
      frame: FRAME,
    }),
    result: ToolContentList,
  },
  open_page: {
    name: "open_page",
    activity: "opening a page",
    description: "Opens another page in your user's editor tabs.",
    parameters: Schema.Struct({
      path: Schema.String.annotate({
        description:
          'The page\'s file ("blog/post.html") or its address under the document ("blog/post", "" for the home page). With no tab open, the answer gives its address',
      }),
    }),
    result: ToolContentList,
  },
  diff_versions: {
    name: "diff_versions",
    activity: "comparing versions",
    description: "Shows what changed between two versions, as a unified diff of each file.",
    parameters: Schema.Struct({
      from: Schema.optionalKey(Schema.String),
      to: Schema.optionalKey(Schema.String),
      path: Schema.optionalKey(Schema.String),
      context: Schema.optionalKey(Schema.Finite),
    }),
    result: ToolContentList,
  },
} as const satisfies Record<string, DocumentToolSpec>;
