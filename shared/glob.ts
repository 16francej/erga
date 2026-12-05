// A glob pattern as a RegExp over a document's paths: ls's `glob` (server/operations/editor.ts), grep's (document/api/operations.ts).

import { escapeRe } from "./html";

/** "**" any folders, "*" any name part, "?" one character, "{a,b}" either; a pattern without a slash matches at any depth, like find -name. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c == "*") {
      if (glob[i + 1] == "*") {
        while (glob[i + 1] == "*") i++;
        if (glob[i + 1] == "/") {
          i++;
          let bare = false;
          while (glob[i + 1] == "*" && glob[i + 2] == "*") {
            let j = i + 2;
            while (glob[j + 1] == "*") j++;
            if (glob[j + 1] == "/") i = j + 1;
            else {
              i = j;
              bare = true;
              break;
            }
          }
          re += bare ? ".*" : "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c == "?") re += "[^/]";
    else if (c == "{") {
      const end = glob.indexOf("}", i);
      if (end > i) {
        re +=
          "(?:" +
          glob
            .slice(i + 1, end)
            .split(",")
            .map(escapeRe)
            .join("|") +
          ")";
        i = end;
      } else re += "\\{";
    } else re += escapeRe(c);
  }
  return new RegExp(glob.includes("/") ? `^${re}$` : `(?:^|/)${re}$`);
}
