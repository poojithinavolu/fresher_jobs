// =========================================================
// MODULAR CURRICULUM TREE (Course -> Main Topic -> Subtopic)
// + HOT TOPICS ROLE-BASED DRILL-DOWN MODAL
// =========================================================
let _facCurriculumCache = [];
let _facCurrCourseFilter = "";

async function loadFacultyCurriculum() {
  const host = document.getElementById("facCurriculumTree");
  const filterHost = document.getElementById("facCurrCourseFilters");
  if (!host) return;
  try {
    const batchSel = document.getElementById("facCurrBatchFilter");
    const selBatch = batchSel ? batchSel.value : "";
    const data = await apiFetch(`/api/faculty/curriculum${selBatch ? `?batch=${encodeURIComponent(selBatch)}` : ""}`);
    _facCurriculumCache = data.items || [];

    if (batchSel && batchSel.options.length <= 1) {
      const allBatches = [...new Set(_facCurriculumCache.map((x) => x.batch_name).filter(Boolean))].sort();
      batchSel.innerHTML = `<option value="">All Batches</option>` + allBatches.map((b) => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
    }

    renderFacCurrCoursePills();
    renderFacultyCurriculumTree();
  } catch (err) {
    host.innerHTML = `<p style="color:var(--muted);margin:0;">${esc(err.message)}</p>`;
  }
}

function renderFacCurrCoursePills() {
  const filterHost = document.getElementById("facCurrCourseFilters");
  if (!filterHost) return;
  const courses = [...new Set(_facCurriculumCache.map((x) => x.course_name).filter(Boolean))].sort();
  filterHost.innerHTML =
    `<button type="button" class="fac-subtab ${!_facCurrCourseFilter ? "active" : ""}" onclick="setFacCurrCourseFilter('')">All Courses (${_facCurriculumCache.length})</button>` +
    courses
      .map((c) => {
        const cnt = _facCurriculumCache.filter((x) => x.course_name === c).length;
        return `<button type="button" class="fac-subtab ${_facCurrCourseFilter === c ? "active" : ""}" onclick="setFacCurrCourseFilter('${escJs(c)}')">${esc(c)} (${cnt})</button>`;
      })
      .join("");
}

function setFacCurrCourseFilter(course) {
  _facCurrCourseFilter = course;
  renderFacCurrCoursePills();
  renderFacultyCurriculumTree();
}

function renderFacultyCurriculumTree() {
  const host = document.getElementById("facCurriculumTree");
  if (!host) return;
  const searchQ = (document.getElementById("facCurrSearch")?.value || "").trim().toLowerCase();
  const statusF = (document.getElementById("facCurrStatusFilter")?.value || "").trim();
  const rows = _facCurriculumCache.filter((x) => {
    if (_facCurrCourseFilter && x.course_name !== _facCurrCourseFilter) return false;
    if (statusF && String(x.status || "Pending") !== statusF) return false;
    if (searchQ && !`${x.course_name} ${x.batch_name} ${x.main_topic} ${x.subtopic_name}`.toLowerCase().includes(searchQ)) return false;
    return true;
  });

  if (!rows.length) {
    host.innerHTML = `<p style="color:var(--muted);margin:0;">No matching curriculum subtopics found.</p>`;
    return;
  }

  // Group: Course -> Batch -> Main Topic -> Subtopics[]
  const courseMap = new Map();
  for (const r of rows) {
    const cKey = r.course_name || "General Course";
    if (!courseMap.has(cKey)) courseMap.set(cKey, new Map());
    const batchMap = courseMap.get(cKey);
    const bKey = r.batch_name || "General Batch";
    if (!batchMap.has(bKey)) batchMap.set(bKey, new Map());
    const topicMap = batchMap.get(bKey);
    const tKey = r.main_topic || "Core";
    if (!topicMap.has(tKey)) topicMap.set(tKey, []);
    topicMap.get(tKey).push(r);
  }

  host.innerHTML = [...courseMap.entries()]
    .map(([courseName, batchMap]) => {
      const courseRows = [...batchMap.values()].flatMap((tm) => [...tm.values()].flat());
      const covCnt = courseRows.filter((x) => x.status === "Covered").length;
      const pct = courseRows.length ? Math.round((covCnt / courseRows.length) * 100) : 0;

      const batchesHtml = [...batchMap.entries()]
        .map(([batchName, topicMap]) => {
          const topicsHtml = [...topicMap.entries()]
            .map(([mainTopic, subs]) => {
              const tCov = subs.filter((s) => s.status === "Covered").length;
              return `
                <details style="margin:6px 0;border:1px solid var(--border);border-radius:10px;background:#fff;padding:8px 12px;" ${tCov < subs.length ? "open" : ""}>
                  <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px;font-weight:700;font-size:0.86rem;">
                    <span>📂 ${esc(mainTopic)}</span>
                    <span class="badge ${tCov === subs.length ? "badge-success" : "badge-info"}">${tCov}/${subs.length} Covered</span>
                  </summary>
                  <div style="margin-top:8px;display:flex;flex-direction:column;gap:6px;">
                    ${subs
                      .map((s) => {
                        const isCov = s.status === "Covered";
                        const note = s.class_note || null;
                        const notePayload = JSON.stringify({
                          note_id: note?.id || "",
                          topic_ref_id: s.id || "",
                          source_type: "curriculum",
                          batch_name: s.batch_name || batchName || "",
                          donor: s.donor || "",
                          course_name: s.course_name || courseName || "",
                          topic_title: s.subtopic_name || "",
                          att_date: (s.covered_at && /^\d{4}-\d{2}-\d{2}/.test(s.covered_at)) ? s.covered_at.slice(0, 10) : getIstDateStr(),
                        });
                        const noteBtns = note
                          ? `${note.file_url ? `<a class="btn btn-notes-link btn-sm" style="padding:3px 9px;font-size:0.72rem;white-space:nowrap;" target="_blank" rel="noopener" href="${esc(note.file_url)}">📄 Notes PDF</a>` : `<button type="button" class="btn btn-notes-link btn-sm" style="padding:3px 9px;font-size:0.72rem;white-space:nowrap;" onclick="openClassNotesPreview('${escJs(note.id)}')">📄 Notes</button>`}
                             <button type="button" class="btn btn-outline btn-sm" style="padding:3px 8px;font-size:0.72rem;" title="Update class speech notes" onclick='openClassNotesModal(${esc(notePayload)})'>↻</button>`
                          : `<button type="button" class="btn btn-outline btn-sm" style="padding:3px 9px;font-size:0.72rem;white-space:nowrap;" onclick='openClassNotesModal(${esc(notePayload)})'>🎙️ Speech Notes</button>`;
                        return `
                          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:8px;background:${isCov ? "#f0fdf4" : "#f8fafc"};border:1px solid ${isCov ? "#bbf7d0" : "#e2e8f0"};">
                            <div style="min-width:0;flex:1;">
                              <strong style="font-size:0.83rem;">${esc(s.subtopic_name)}</strong>
                              <span style="font-size:0.72rem;color:var(--muted);margin-left:6px;">${isCov && s.assessment_id ? "✅ Test Ready" : isCov ? "✅ Covered" : "⏳ Pending"}</span>
                            </div>
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              ${noteBtns}
                              ${
                                isCov
                                  ? `<span class="badge badge-success">Covered</span>`
                                  : `<button type="button" class="btn btn-primary btn-sm" style="padding:4px 10px;font-size:0.74rem;" onclick="markCurriculumSubtopicCovered('${escJs(s.id)}',this)">✓ Mark Covered &amp; Auto-Test</button>`
                              }
                            </div>
                          </div>`;
                      })
                      .join("")}
                  </div>
                </details>`;
            })
            .join("");

          const batchRows = [...topicMap.values()].flat();
          const bCov = batchRows.filter((x) => x.status === "Covered").length;
          return `
            <details style="margin:10px 0;padding:10px 12px;border-radius:11px;background:#f8fafc;border:1px solid var(--border);">
              <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-weight:800;font-size:0.88rem;">
                <span>🏷️ ${esc(batchName)}</span>
                <span class="badge ${bCov === batchRows.length ? "badge-success" : "badge-info"}">${bCov}/${batchRows.length} Covered</span>
              </summary>
              <div style="margin-top:8px;">${topicsHtml}</div>
            </details>`;
        })
        .join("");

      return `
        <details open style="margin-bottom:14px;border:1.5px solid var(--border);border-radius:14px;padding:12px 16px;background:#fff;">
          <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <strong style="font-size:1rem;">🎓 ${esc(courseName)}</strong>
            <span style="display:flex;align-items:center;gap:8px;">
              <span class="badge badge-purple">${covCnt}/${courseRows.length} subtopics (${pct}%)</span>
            </span>
          </summary>
          <div style="height:6px;background:#e2e8f0;border-radius:99px;margin:8px 0 10px;overflow:hidden;">
            <div style="height:100%;width:${pct}%;background:var(--accent,#0d9488);border-radius:99px;"></div>
          </div>
          ${batchesHtml}
        </details>`;
    })
    .join("");
}

async function markCurriculumSubtopicCovered(subId, btn) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Generating Test...";
  }
  clearAlert("facTopicFeedback");
  try {
    const res = await apiFetch("/api/faculty/curriculum-mark-covered", {
      method: "POST",
      body: JSON.stringify({ id: subId }),
    });
    showAlert("facTopicFeedback", res.message || "Subtopic marked Covered & test generated!");
    await Promise.all([loadFacultyCurriculum(), loadFacultyDashboard(), (typeof loadFacultyCompletedTopics === "function" ? loadFacultyCompletedTopics() : Promise.resolve())]);
  } catch (err) {
    showAlert("facTopicFeedback", err.message, true);
    if (btn) {
      btn.disabled = false;
      btn.textContent = "✓ Mark Covered & Auto-Test";
    }
  }
}

// Group student Topic Tests cleanly by Course -> Main Topic -> Subtopic
function renderStudentTopicTestsGrouped(assessments) {
  const host = document.getElementById("stuAssessmentsList");
  if (!host) return;
  if (!assessments || !assessments.length) {
    host.innerHTML = `<p style="color:var(--muted);margin:0;">No topic assessments assigned to your batch yet.</p>`;
    return;
  }

  // Parse subject="Course — Main Topic" back into hierarchy cleanly
  const courseMap = new Map();
  for (const a of assessments) {
    const rawSubj = String(a.subject || "General Course");
    const parts = rawSubj.split(/\s+[—–-]\s+/);
    const courseName = parts.length >= 2 ? parts[0].trim() : rawSubj;
    const mainTopic = parts.length >= 2 ? parts.slice(1).join(" — ").trim() : "Core Topics";
    if (!courseMap.has(courseName)) courseMap.set(courseName, new Map());
    const tm = courseMap.get(courseName);
    if (!tm.has(mainTopic)) tm.set(mainTopic, []);
    tm.get(mainTopic).push(a);
  }

  host.innerHTML = [...courseMap.entries()]
    .map(([courseName, topicMap]) => {
      const allInCourse = [...topicMap.values()].flat();
      const doneCnt = allInCourse.filter((x) => Boolean(x.result)).length;
      const topicsHtml = [...topicMap.entries()]
        .map(([mainTopic, list]) => `
          <details open style="margin:8px 0;border:1px solid var(--border);border-radius:11px;padding:10px 12px;background:#fff;">
            <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:0.88rem;">
              <span>📂 ${esc(mainTopic)}</span>
              <span class="badge badge-neutral">${list.length} test${list.length === 1 ? "" : "s"}</span>
            </summary>
            <div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;">
              ${list
                .map((a) => `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:#f8fafc;flex-wrap:wrap;">
                    <div>
                      <strong style="font-size:0.88rem;">${esc(a.topic || a.title)}</strong>
                      <div style="font-size:0.76rem;color:var(--muted);">${a.questions.length} MCQs · Assigned ${esc(a.created_at)}</div>
                    </div>
                    <div>
                      ${
                        a.result
                          ? `<span class="badge ${a.result.percentage >= 60 ? "badge-success" : "badge-danger"}">Completed: ${a.result.score}/${a.result.total} (${a.result.percentage}%)</span>`
                          : `<button type="button" class="btn btn-primary btn-sm" onclick="openTopicAssessment('${esc(a.id)}')">Start Test →</button>`
                      }
                    </div>
                  </div>`)
                .join("")}
            </div>
          </details>`)
        .join("");
      return `
        <details open style="margin-bottom:14px;border:1.5px solid var(--border);border-radius:14px;padding:12px 16px;background:#fff;">
          <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            <strong style="font-size:1rem;">🎓 ${esc(courseName)}</strong>
            <span class="badge badge-info">${doneCnt}/${allInCourse.length} completed</span>
          </summary>
          ${topicsHtml}
        </details>`;
    })
    .join("");
}

// =========================================================
// HOT TOPIC INDIVIDUAL FULL-PAGE VIEW (NO POPUP MODAL)
// =========================================================
let _activeHotTopicSkill = "";

function prepareActiveHotTopic() {
  if (!_activeHotTopicSkill) return;
  if (typeof openWeakTopicPractice === "function") {
    openWeakTopicPractice([_activeHotTopicSkill]);
  }
}

async function openHotTopicDetail(skillName, updateHash = true) {
  const role = getRole() === "faculty" ? "faculty" : "student";
  const prefix = role === "faculty" ? "fac" : "stu";
  _activeHotTopicSkill = skillName;

  // Navigate to dedicated full-page tab section
  switchPortalTab(role, "hottopic", false);
  if (updateHash) {
    window.location.hash = `#/${role}/hottopic/${encodeURIComponent(skillName)}`;
  }

  const titleEl = document.getElementById(`${prefix}HtPageTitle`);
  const subEl = document.getElementById(`${prefix}HtPageSub`);
  const bodyEl = document.getElementById(`${prefix}HtPageBody`);
  const topEl = document.getElementById(`${prefix}TopTitle`);
  if (topEl) topEl.textContent = `${skillName} — Role Breakdown`;
  if (!bodyEl) return;

  if (titleEl) titleEl.textContent = `🔥 ${skillName}`;
  const prepBtn = document.getElementById("stuHtPracticeBtn");
  if (prepBtn && role === "student") {
    prepBtn.textContent = `🎯 Prepare for ${skillName} (MCQ Test)`;
  }
  if (subEl) subEl.textContent = "Analyzing matching scraped job requirements...";
  bodyEl.innerHTML = `<div class="panel-card"><p style="color:var(--muted);margin:0;">Loading role-wise breakdown for ${esc(skillName)}...</p></div>`;

  try {
    const data = await apiFetch(`/api/hot-topics/detail?skill=${encodeURIComponent(skillName)}`);
    const isFaculty = role === "faculty";
    if (subEl) {
      subEl.textContent = `${data.matching_jobs || 0} matching job(s)${data.companies?.length ? ` · Hiring: ${data.companies.slice(0, 6).join(", ")}` : ""}`;
    }

    const roles = data.roles || [];
    const curatedRoles = roles.filter((r) => Array.isArray(r.subtopics) && r.subtopics.length > 0);
    const otherRoles = roles.filter((r) => !Array.isArray(r.subtopics) || r.subtopics.length === 0);

    const coSummaryHtml = (data.top_co_skills || []).length
      ? `<div class="panel-card" style="margin-bottom:14px;">
          <div class="panel-header" style="margin-bottom:8px;"><h2 style="font-size:0.95rem;">🤝 Most Often Asked Together With ${esc(skillName)}</h2></div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${data.top_co_skills.map((cs) => `<span class="badge badge-info" style="font-size:0.78rem;padding:5px 10px;">${esc(cs.name)} · ${cs.count}</span>`).join("")}
          </div>
        </div>`
      : "";

    const renderRoleCard = (r) => {
      const hasSubs = Array.isArray(r.subtopics) && r.subtopics.length > 0;
      const subCount = hasSubs ? r.subtopics.length : 0;
      return `
        <details class="hot-role-collapse">
          <summary class="hot-role-summary">
            <span class="hot-role-title">💼 ${esc(r.role)}</span>
            <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${hasSubs ? `<span class="badge badge-purple" style="font-size:0.7rem;">${subCount} topic${subCount === 1 ? "" : "s"}</span>` : ""}
              <span class="badge ${r.job_count > 0 ? "badge-info" : "badge-neutral"}" style="font-size:0.72rem;">${r.job_count} ${r.job_count === 1 ? "job" : "jobs"}</span>
              <span class="hot-role-chevron" aria-hidden="true">▾</span>
            </span>
          </summary>
          <div class="hot-role-body">
            ${r.co_skills?.length ? `<div style="font-size:0.78rem;color:var(--muted);margin-bottom:8px;"><strong>Often asked together:</strong> ${esc(r.co_skills.join(", "))}</div>` : ""}
            ${
              hasSubs
                ? `<div style="display:flex;flex-wrap:wrap;gap:6px;">
                    ${r.subtopics
                      .map((st) =>
                        isFaculty
                          ? `<button type="button" class="btn btn-outline btn-sm" style="font-size:0.78rem;padding:5px 10px;" onclick="scheduleHotTopic('${escJs(skillName)}', '${escJs(st)}')">+ ${esc(st)}</button>`
                          : `<span class="badge badge-neutral" style="font-size:0.78rem;padding:5px 10px;">${esc(st)}</span>`
                      )
                      .join("")}
                  </div>`
                : `<div style="font-size:0.78rem;color:var(--muted);">Click "Prepare for ${esc(skillName)}" above to practice MCQs for this role.</div>`
            }
          </div>
        </details>`;
    };

    if (!roles.length) {
      bodyEl.innerHTML = coSummaryHtml + `<div class="panel-card"><p style="color:var(--muted);margin:0;">No job-role breakdown available for ${esc(skillName)} yet.</p></div>`;
      return;
    }

    const curatedHtml = curatedRoles.length
      ? `<div style="margin-bottom:16px;">
          <h3 style="margin:0 0 10px;font-size:0.9rem;color:var(--muted);text-transform:uppercase;letter-spacing:0.04em;">Key Interview Subtopics by Role</h3>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px;align-items:start;">${curatedRoles.map(renderRoleCard).join("")}</div>
        </div>`
      : "";

    const otherHtml = otherRoles.length
      ? `<div>
          <h3 style="margin:0 0 10px;font-size:0.9rem;color:var(--muted);text-transform:uppercase;letter-spacing:0.04em;">${curatedRoles.length ? "Other Scraped Roles Requiring This Skill" : "Job Roles Requiring This Skill"}</h3>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;align-items:start;">${otherRoles.map(renderRoleCard).join("")}</div>
        </div>`
      : "";

    bodyEl.innerHTML = coSummaryHtml + curatedHtml + otherHtml;
  } catch (err) {
    bodyEl.innerHTML = `<div class="alert alert-err show">${esc(err.message)}</div>`;
  }
}
