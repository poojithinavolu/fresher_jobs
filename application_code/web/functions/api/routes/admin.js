import { handleAdminCore } from "./admin/core.js";
import { handleAdminGeofence } from "./admin/geofence.js";
import { handleAdminOps } from "./admin/ops.js";

const SUB_HANDLERS = [
  handleAdminCore,
  handleAdminGeofence,
  handleAdminOps,
];

export async function handleAdminRoutes(context, url, path, cfg) {
  for (const h of SUB_HANDLERS) {
    const res = await h(context, url, path, cfg);
    if (res) return res;
  }
  return null;
}
