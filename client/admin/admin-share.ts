// "Connect an agent" on every admin page (server/admin/layout.ts: the icon in the header bar, upper right, as in the
// editor): the same dialog as on every page (client/common/connect-dialog.ts), with a token for admin access. Built by
// client/build.ts to admin-share.js.

import { mountConnectDialog } from "../common/connect-dialog";

const button = document.getElementById("btn-share");
if (button) mountConnectDialog({ button, root: document, address: () => location.pathname, tokens: true, admin: true });
