import { handleFacultyDashboardAttendance } from "./faculty/dashboard_attendance.js";
import { handleFacultyCurriculumTopics } from "./faculty/curriculum_topics.js";
import { handleFacultyClassroom } from "./faculty/classroom.js";

const SUB_HANDLERS = [
  handleFacultyDashboardAttendance,
  handleFacultyCurriculumTopics,
  handleFacultyClassroom,
];

export async function handleFacultyRoutes(context, url, path, cfg) {
  for (const h of SUB_HANDLERS) {
    const res = await h(context, url, path, cfg);
    if (res) return res;
  }
  return null;
}
