import { CORS_HEADERS, DEFAULT_STUDENT_SHEET_ID, getRepoConfig, jsonResponse } from "./lib/config.js";
import { handlePublicAuthRoutes } from "./routes/public_auth.js";
import { handleHrRoutes } from "./routes/hr.js";
import { handleStudentRoutes } from "./routes/student.js";
import { handleAdminRoutes } from "./routes/admin.js";
import { handleFacultyRoutes } from "./routes/faculty.js";
import { handleGeofenceRoutes } from "./routes/geofence.js";

const ROUTE_HANDLERS = [
  handlePublicAuthRoutes,
  handleHrRoutes,
  handleStudentRoutes,
  handleAdminRoutes,
  handleFacultyRoutes,
  handleGeofenceRoutes,
];

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  const path = url.pathname;
  const { owner, repo, workflow } = getRepoConfig(env);
  const studentSheetId = env.STUDENT_SHEET_ID || DEFAULT_STUDENT_SHEET_ID;
  const cfg = { owner, repo, workflow, studentSheetId };

  for (const handler of ROUTE_HANDLERS) {
    const res = await handler(context, url, path, cfg);
    if (res) return res;
  }

  return jsonResponse({ ok: false, error: "Not found" }, 404);
}
