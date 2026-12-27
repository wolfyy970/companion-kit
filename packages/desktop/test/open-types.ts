import type * as made from "../src/connection/types.js";
import type * as shown from "../../ui/src/open/types.js";
import type * as madePermission from "../src/permissions/types.js";
import type * as shownPermission from "../../ui/src/permissions/types.js";

/** Not run: the type check fails here when the two packages no longer mean the same by a view and an action. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const view: Same<made.OpenView, shown.OpenView> = true;
export const action: Same<made.OpenAction, shown.OpenAction> = true;
export const permission: Same<madePermission.PermissionView, shownPermission.PermissionView> = true;
export const permissionAction: Same<madePermission.PermissionAction, shownPermission.PermissionAction> = true;
