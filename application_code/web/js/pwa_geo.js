// =========================================================
// 5. PWA INSTALL & SERVICE WORKER
// =========================================================
let deferredInstallPrompt = null;

function isRunningStandalone() {
  return (
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    window.navigator.standalone === true
  );
}

function showInstallButtons() {
  if (isRunningStandalone()) {
    hideInstallButtons();
    return;
  }
  document.querySelectorAll(".pwa-install-btn").forEach((el) => el.classList.remove("hidden"));
  document.getElementById("pwaLoginInstallWrap")?.classList.remove("hidden");
}

function hideInstallButtons() {
  document.querySelectorAll(".pwa-install-btn").forEach((el) => el.classList.add("hidden"));
  document.getElementById("pwaLoginInstallWrap")?.classList.add("hidden");
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

// Always show the Install App option when opened in a normal browser tab (iOS Safari never fires beforeinstallprompt, and Android Chrome may suppress it after a cooldown)
window.addEventListener("DOMContentLoaded", showInstallButtons);
showInstallButtons();

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  showInstallButtons();
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  hideInstallButtons();
});

function showInstallGuideBanner(title, stepsHtml) {
  let el = document.getElementById("pwaInstallGuideToast");
  if (!el) {
    el = document.createElement("div");
    el.id = "pwaInstallGuideToast";
    el.style.cssText =
      "position:fixed;left:14px;right:14px;top:max(14px,env(safe-area-inset-top));z-index:2000;" +
      "max-width:440px;margin:0 auto;background:#ffffff;color:#0f172a;border:1.5px solid #cbd5e1;" +
      "border-radius:16px;padding:14px 16px;box-shadow:0 18px 42px rgba(10,85,140,0.22);font-size:0.86rem;line-height:1.45;";
    document.body.appendChild(el);
  }
  el.innerHTML =
    `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">` +
    `<strong style="color:#0a558c;font-size:0.94rem;">${title}</strong>` +
    `<button type="button" aria-label="Close" onclick="document.getElementById('pwaInstallGuideToast')?.remove()" ` +
    `style="border:none;background:#f1f5f9;color:#475569;border-radius:8px;padding:4px 9px;font-weight:700;cursor:pointer;">✕</button>` +
    `</div>${stepsHtml}`;
}

async function triggerPwaInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    try {
      const choice = await deferredInstallPrompt.userChoice;
      if (choice?.outcome === "accepted") hideInstallButtons();
    } catch {}
    deferredInstallPrompt = null;
    return;
  }
  const ua = navigator.userAgent || "";
  if (/iphone|ipad|ipod/i.test(ua)) {
    showInstallGuideBanner(
      "📲 Install on iPhone / iPad",
      `<ol style="margin:0;padding-left:18px;">` +
        `<li>Open this link in <strong>Safari</strong> (not WhatsApp preview).</li>` +
        `<li>Tap <strong>≡</strong> → <strong>Share (↑)</strong>.</li>` +
        `<li>Scroll down → tap <strong>Add to Home Screen</strong> → <strong>Add</strong>.</li>` +
        `</ol>`
    );
    return;
  }
  showInstallGuideBanner(
    "📲 Install on Android",
    `<ol style="margin:0;padding-left:18px;">` +
      `<li>Open this link in <strong>Chrome</strong> (not WhatsApp preview).</li>` +
      `<li>Tap the <strong>⋮</strong> menu button.</li>` +
      `<li>Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>).</li>` +
      `</ol>` +
      `<div style="margin-top:6px;font-size:0.78rem;color:#64748b;">If you see <strong>Open app</strong>, QL Portal is already installed!</div>`
  );
}

// =========================================================
// 6. GEOLOCATION ATTENDANCE (Dual 1-Hour IST Windows)
// =========================================================
let lastGeoAutoAttemptMs = 0;

function windowStateLabel(state) {
  return {
    before: { text: "Upcoming", cls: "badge-neutral" },
    checkin: { text: "Check-In Open", cls: "badge-success" },
    overlap: { text: "Check-In / Out Open", cls: "badge-success" },
    midday: { text: "In Class", cls: "badge-info" },
    checkout: { text: "Check-Out Open", cls: "badge-success" },
    closed: { text: "Window Closed", cls: "badge-neutral" },
    offday: { text: "No Class Today", cls: "badge-neutral" },
    disabled: { text: "GPS Off", cls: "badge-neutral" },
  }[state] || { text: state, cls: "badge-neutral" };
}

function attStatusBadgeClass(st) {
  if (st === "Present") return "badge-success";
  if (st === "Half Day") return "badge-info";
  return "badge-warn";
}

// =========================================================
// 6A. OFFLINE GPS QUEUE (IndexedDB) + LIVE CLASSROOM PIN/QR
// =========================================================
const GEO_DB_NAME = "ql_geo_offline_db";
const GEO_STORE = "pending_checks";
let facPinIntervalId = null;
let facPinBatch = "";
let facPinRemaining = 0;

function openGeoQueueDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error("IndexedDB unavailable"));
    const req = indexedDB.open(GEO_DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(GEO_STORE)) {
        db.createObjectStore(GEO_STORE, { keyPath: "client_event_id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function queueOfflineGeoEvent(ev) {
  const db = await openGeoQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(GEO_STORE, "readwrite");
    tx.objectStore(GEO_STORE).put(ev);
    tx.oncomplete = () => resolve(ev);
    tx.onerror = () => reject(tx.error);
  });
}

async function getPendingGeoEvents() {
  try {
    const db = await openGeoQueueDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(GEO_STORE, "readonly");
      const req = tx.objectStore(GEO_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

async function removePendingGeoEvents(ids) {
  if (!ids.length) return;
  try {
    const db = await openGeoQueueDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(GEO_STORE, "readwrite");
      const store = tx.objectStore(GEO_STORE);
      ids.forEach((id) => store.delete(id));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {}
}

function getGeoCacheKey() {
  const u = getUser() || {};
  return `ql_geo_cfg_${(u.email || getRole() || "anon").toLowerCase()}`;
}

function getUrlHashParams() {
  const h = window.location.hash || "";
  const qIdx = h.indexOf("?");
  if (qIdx === -1) return new URLSearchParams();
  return new URLSearchParams(h.slice(qIdx + 1));
}

function stopFacultyLivePin() {
  if (facPinIntervalId) { clearInterval(facPinIntervalId); facPinIntervalId = null; }
  facPinBatch = "";
  const card = document.getElementById("facLivePinCard");
  if (card) card.classList.add("hidden");
}

async function refreshFacultyLivePin(batchName) {
  const card = document.getElementById("facLivePinCard");
  if (!card || !batchName) return stopFacultyLivePin();
  facPinBatch = batchName;
  try {
    const data = await apiFetch(`/api/faculty/classroom-pin?batch=${encodeURIComponent(batchName)}`);
    if (!data.require_pin || !data.pin) {
      return stopFacultyLivePin();
    }
    card.classList.remove("hidden");
    document.getElementById("facLivePinDigits").textContent = data.pin;
    facPinRemaining = Number(data.expires_in_sec) || 60;
    document.getElementById("facLivePinTimer").textContent = `Rotates in ${facPinRemaining}s (Anti-Fake-GPS active)`;
    const qrImg = document.getElementById("facLivePinQr");
    if (qrImg && data.qr_payload) {
      qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(data.qr_payload)}`;
    }
    if (facPinIntervalId) clearInterval(facPinIntervalId);
    facPinIntervalId = setInterval(() => {
      if (document.getElementById("facultyView").classList.contains("hidden") || !facPinBatch) {
        return stopFacultyLivePin();
      }
      facPinRemaining--;
      if (facPinRemaining <= 0) {
        refreshFacultyLivePin(facPinBatch);
      } else {
        const tEl = document.getElementById("facLivePinTimer");
        if (tEl) tEl.textContent = `Rotates in ${facPinRemaining}s (Anti-Fake-GPS active)`;
      }
    }, 1000);
  } catch {
    stopFacultyLivePin();
  }
}

async function flushOfflineGeoQueue(role, silent = false) {
  if (!navigator.onLine) return 0;
  const pending = await getPendingGeoEvents();
  if (!pending.length) return 0;
  const prefix = role === "student" ? "stu" : "fac";
  const fbId = `${prefix}GeoFeedback`;
  try {
    const res = await apiFetch("/api/geofence/sync-offline", {
      method: "POST",
      body: JSON.stringify({ events: pending }),
    });
    const doneIds = (res.results || [])
      .filter((r) => r.ok || ["CLOCK_REJECTED", "LOW_ACCURACY", "OUTSIDE_WINDOW", "OUTSIDE_RADIUS", "PIN_INVALID", "DEVICE_ID_MISSING", "DEVICE_ALREADY_USED", "DEVICE_MISMATCH", "DEVICE_BOUND_OTHER"].includes(r.status))
      .map((r) => r.id);
    await removePendingGeoEvents(doneIds);
    const okCount = Number(res.synced || 0);
    if (!silent || okCount > 0) {
      const rejCount = doneIds.length - okCount;
      showAlert(
        fbId,
        `Synced ${okCount} offline attendance event(s)${rejCount > 0 ? ` (${rejCount} rejected by time/distance/PIN rules)` : ""}!`,
        okCount === 0 && rejCount > 0
      );
    }
    return okCount;
  } catch {
    return 0;
  }
}

window.addEventListener("online", async () => {
  const role = getRole();
  if (getToken() && (role === "student" || role === "faculty")) {
    await flushOfflineGeoQueue(role, false);
    await loadGeofenceStatus(role, false);
  }
});

async function loadGeofenceStatus(role, allowAutoCheck = false) {
  const prefix = role === "student" ? "stu" : "fac";
  const bodyEl = document.getElementById(`${prefix}GeoBody`);
  const timeEl = document.getElementById(`${prefix}GeoServerTime`);
  if (!bodyEl) return;

  // Auto-flush any offline events first when online
  if (navigator.onLine) {
    await flushOfflineGeoQueue(role, true);
  }
  const pendingEvents = await getPendingGeoEvents();
  const pendingBanner = pendingEvents.length
    ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 12px;margin-bottom:10px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;font-size:0.8rem;color:#92400e;">
        <span>📦 <strong>${pendingEvents.length}</strong> offline GPS check-in(s) waiting to sync</span>
        <button type="button" class="btn btn-outline btn-sm" onclick="flushOfflineGeoQueue('${escJs(role)}',false).then(()=>loadGeofenceStatus('${escJs(role)}',false))">↻ Sync Now</button>
      </div>`
    : "";

  let data = null;
  let isOfflineCache = false;
  try {
    data = await apiFetch("/api/geofence/status");
    try { localStorage.setItem(getGeoCacheKey(), JSON.stringify(data)); } catch {}
  } catch (err) {
    try {
      const cached = localStorage.getItem(getGeoCacheKey());
      if (cached) { data = JSON.parse(cached); isOfflineCache = true; }
    } catch {}
    if (!data) {
      bodyEl.innerHTML = pendingBanner + `<p style="color:var(--muted);margin:0;">${esc(err.message)}</p>`;
      return;
    }
  }

  if (timeEl) {
    timeEl.textContent = isOfflineCache
      ? `Offline Mode (using saved schedule)`
      : data.server_time
        ? `Server IST: ${data.server_time}${data.day ? ` (${data.day})` : ""}`
        : "";
  }

  if (data.needs_individual_login) {
    const stripEl = document.getElementById(`${prefix}MobStatusStrip`);
    if (stripEl) stripEl.innerHTML = `<span class="strip-dot warn"></span><span>Sign in individually for GPS attendance</span>`;
    bodyEl.innerHTML = `<p style="color:var(--muted);margin:0;">Sign in with your individual email/password to enable automatic location attendance.</p>`;
    return;
  }

  const batches = data.batches || [];
  if (!batches.length) {
    bodyEl.innerHTML = pendingBanner + `<p style="color:var(--muted);margin:0;">No batch assigned yet. Ask Admin to assign your batch.</p>`;
    return;
  }

  // Check if student opened via QR scan URL (#/student/dashboard?batch=...&pin=XXXXXX)
  const hp = getUrlHashParams();
  const qrPin = (hp.get("pin") || "").replace(/\D/g, "");
  const qrBatch = (hp.get("batch") || "").trim().toLowerCase();

  // Update Concept 2 floating white status strip inside curved header
  const stripEl = document.getElementById(`${prefix}MobStatusStrip`);
  if (stripEl && batches.length) {
    const b0 = batches[0];
    const t0 = b0.today || {};
    if (!b0.geo_enabled) {
      stripEl.innerHTML = `<span class="strip-dot"></span><span>GPS Attendance: Off</span>`;
    } else {
      const st0 = t0.status || "Absent";
      const dotCls = st0 === "Present" || st0 === "Half Day" ? "strip-dot" : "strip-dot warn";
      const detail = t0.check_out_at
        ? `Out: ${esc(t0.check_out_at.slice(11, 16))} IST${t0.check_out_dist_m !== null ? ` (${t0.check_out_dist_m}m)` : ""}`
        : t0.check_in_at
          ? `Check-In: ${esc(t0.check_in_at.slice(11, 16))} IST${t0.check_in_dist_m !== null ? ` (${t0.check_in_dist_m}m)` : ""}`
          : isOfflineCache
            ? "Offline Mode"
            : esc(windowStateLabel(b0.window?.state).text);
      stripEl.innerHTML = `<span class="${dotCls}"></span><span>Today: ${esc(st0)}</span><span class="strip-sep">|</span><span>${detail}</span>`;
    }
  }

  bodyEl.innerHTML =
    pendingBanner +
    batches
      .map((b, bi) => {
        const w = b.window || {};
        const t = b.today || {};
        const wl = windowStateLabel(w.state);
        const liveDot = ["checkin", "checkout", "overlap"].includes(w.state) ? `<span class="geo-pulse"></span>` : "";
        const canCheckNow = b.geo_enabled && (isOfflineCache || ["checkin", "checkout", "overlap"].includes(w.state));
        const inMissing = !t.check_in_at;
        const outMissing = !t.check_out_at;
        const needsCheck =
          (w.state === "checkin" && inMissing) ||
          (w.state === "checkout" && outMissing) ||
          (w.state === "overlap" && (inMissing || outMissing));
        const needPinInput = role === "student" && b.require_pin && canCheckNow;
        const prefillPin = qrPin && (!qrBatch || qrBatch === b.batch_name.toLowerCase()) ? qrPin : "";
        return `
          <div style="padding:${batches.length > 1 ? "12px 0" : "0"};${batches.length > 1 ? "border-bottom:1px solid var(--border);" : ""}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div>
                <strong>${esc(b.batch_name)}</strong>
                ${b.require_pin ? `<span class="badge badge-purple" style="margin-left:4px;">🔐 Code Required</span>` : ""}
                ${b.location_label ? `<span style="font-size:0.8rem;color:var(--muted);"> · ${esc(b.location_label)} (${b.radius_m}m)</span>` : ""}
                ${b.geo_enabled ? `<div style="font-size:0.78rem;color:var(--muted);">In: ${esc(w.checkin_window)} IST &nbsp;|&nbsp; Out: ${esc(w.checkout_window)} IST</div>` : `<div style="font-size:0.78rem;color:var(--muted);">GPS attendance is not enabled for this batch yet.</div>`}
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <span class="badge ${wl.cls}">${liveDot}${esc(isOfflineCache ? "Offline Ready" : wl.text)}</span>
                ${b.geo_enabled ? `<span class="badge ${attStatusBadgeClass(t.status)}">Today: ${esc(t.status || "Absent")}</span>` : ""}
              </div>
            </div>
            ${b.geo_enabled ? `
              <div class="geo-pills-row">
                <div class="geo-slot-pill ${t.check_in_at ? "verified" : ""}">In: ${t.check_in_at ? `${esc(t.check_in_at.slice(11, 16))} ✓` : esc(w.checkin_window)}</div>
                <div class="geo-slot-pill ${t.check_out_at ? "verified" : ""}">Out: ${t.check_out_at ? `${esc(t.check_out_at.slice(11, 16))} ✓` : esc(w.checkout_window)}</div>
              </div>` : ""}
            ${canCheckNow && !needPinInput ? `<button type="button" class="btn btn-geo-verify" style="width:100%;margin-top:4px;border-radius:13px;padding:11px 16px;" onclick="performGeoCheckIn('${escJs(role)}','${escJs(b.batch_name)}',this,false)">${needsCheck ? "📍 Verify Location Now" : "↻ Re-Verify Location"}</button>` : ""}
            ${needPinInput ? `
              <div class="pin-input-row">
                <input id="geoPinInput_${bi}" type="text" maxlength="6" inputmode="numeric" placeholder="6-digit code" value="${esc(prefillPin)}" />
                <button type="button" class="btn btn-geo-verify" onclick="performGeoCheckIn('${escJs(role)}','${escJs(b.batch_name)}',this,false,'geoPinInput_${bi}')">✓ Verify Code &amp; GPS</button>
              </div>` : ""}
            ${b.geo_enabled ? `
              <div class="geo-slots">
                <div class="geo-slot">
                  <div class="geo-slot-label">Check-In (${esc(w.checkin_window)})</div>
                  <div class="geo-slot-value">${t.check_in_at ? `✅ ${esc(t.check_in_at.slice(11, 16))} IST` : "Pending"}</div>
                  <div class="geo-slot-sub">${t.check_in_dist_m !== null ? `${t.check_in_dist_m}m from pin` : "Start window"}</div>
                </div>
                <div class="geo-slot">
                  <div class="geo-slot-label">Check-Out (${esc(w.checkout_window)})</div>
                  <div class="geo-slot-value">${t.check_out_at ? `✅ ${esc(t.check_out_at.slice(11, 16))} IST` : "Pending"}</div>
                  <div class="geo-slot-sub">${t.check_out_dist_m !== null ? `${t.check_out_dist_m}m from pin` : "End window"}</div>
                </div>
                <div class="geo-slot">
                  <div class="geo-slot-label">Rule Summary</div>
                  <div class="geo-slot-value">${isOfflineCache ? "Offline Queue" : "2 Windows"}</div>
                  <div class="geo-slot-sub">Both = Present · One = Half Day</div>
                </div>
              </div>` : ""}
          </div>`;
      })
      .join("");

  // Render compact recent history if present
  const hist = data.history || [];
  if (hist.length) {
    bodyEl.innerHTML += `
      <details style="margin-top:12px;">
        <summary style="cursor:pointer;font-size:0.82rem;font-weight:700;color:var(--accent);">Recent Attendance History (${hist.length})</summary>
        <div class="table-wrap" style="margin-top:8px;">
          <table class="data-table">
            <thead><tr><th>Date</th><th>Batch</th><th>Check-In</th><th>Check-Out</th><th>Status</th><th>Source</th></tr></thead>
            <tbody>${hist.slice(0, 10).map((h) => `<tr><td>${esc(h.att_date)}</td><td>${esc(h.batch_name)}</td><td>${h.check_in_at ? esc(h.check_in_at.slice(11, 16)) : "—"}</td><td>${h.check_out_at ? esc(h.check_out_at.slice(11, 16)) : "—"}</td><td><span class="badge ${attStatusBadgeClass(h.status)}">${esc(h.status)}</span></td><td>${esc(h.source || "GPS")}</td></tr>`).join("")}</tbody>
          </table>
        </div>
      </details>`;
  }

  // Automatic GPS check on app open during active window (skip empty PIN; auto-submit if QR PIN present!)
  if (allowAutoCheck && Date.now() - lastGeoAutoAttemptMs > 30000) {
    const pendingBatch = batches.find((b) => {
      if (!b.geo_enabled) return false;
      if (role === "student" && b.require_pin && !(qrPin && (!qrBatch || qrBatch === b.batch_name.toLowerCase()))) {
        return false;
      }
      const st = b.window?.state;
      const t = b.today || {};
      return (st === "checkin" && !t.check_in_at) || (st === "checkout" && !t.check_out_at) || (st === "overlap" && (!t.check_in_at || !t.check_out_at));
    });
    if (pendingBatch) {
      lastGeoAutoAttemptMs = Date.now();
      const idx = batches.indexOf(pendingBatch);
      const usePin = role === "student" && pendingBatch.require_pin && qrPin ? qrPin : "";
      performGeoCheckIn(role, pendingBatch.batch_name, null, true, usePin ? `geoPinInput_${idx}` : null);
    }
  }
}

function performGeoCheckIn(role, batchName, btnEl = null, isAuto = false, pinInputId = null) {
  const prefix = role === "student" ? "stu" : "fac";
  const fbId = `${prefix}GeoFeedback`;
  const origLabel = btnEl ? btnEl.textContent : "📍 Check Location Now";
  const pinVal = pinInputId ? (document.getElementById(pinInputId)?.value || "").trim() : "";

  if (!navigator.geolocation) {
    showAlert(fbId, "Geolocation is not supported on this browser/device.", true);
    return;
  }
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "Checking GPS...";
  } else if (isAuto) {
    showAlert(fbId, "Auto-checking your location for attendance window...");
  }

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const devId = await getOrCreateDeviceId();
      const devLabel = getDeviceLabel();
      const payload = {
        batch_name: batchName,
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy_m: pos.coords.accuracy,
        pin: pinVal,
        device_id: devId,
        device_label: devLabel,
      };
      const saveOffline = async () => {
        const eid = (crypto.randomUUID ? crypto.randomUUID() : `ev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
        const capMs = Date.now();
        const istTime = new Date(capMs + 5.5 * 3600 * 1000).toISOString().slice(11, 16);
        await queueOfflineGeoEvent({
          client_event_id: eid,
          batch_name: batchName,
          lat: payload.lat,
          lng: payload.lng,
          accuracy_m: payload.accuracy_m,
          captured_at_ms: capMs,
          pin: pinVal,
          device_id: devId,
          device_label: devLabel,
        });
        showAlert(fbId, `Offline — saved GPS location at ${istTime} IST (±${Math.round(payload.accuracy_m)}m). Will auto-upload when internet returns.`);
        await loadGeofenceStatus(role, false);
      };

      if (!navigator.onLine) {
        try { await saveOffline(); } catch { showAlert(fbId, "Offline storage unavailable.", true); }
        if (btnEl) { btnEl.disabled = false; btnEl.textContent = origLabel; }
        return;
      }

      try {
        const res = await apiFetch("/api/geofence/check-in", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        showAlert(fbId, res.message || "Attendance verified!");
        await loadGeofenceStatus(role, false);
      } catch (err) {
        // Fallback to offline queue ONLY on true network failure (TypeError / Failed to fetch)
        if (err instanceof TypeError || /failed to fetch|network/i.test(err.message || "")) {
          try { await saveOffline(); } catch { showAlert(fbId, err.message, true); }
        } else {
          showAlert(fbId, err.message, true);
        }
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.textContent = origLabel;
        }
      }
    },
    (geoErr) => {
      const msg =
        geoErr.code === 1
          ? "Location permission denied. Enable Location access for Chrome / this app in your phone settings and retry."
          : "Could not lock GPS signal. Turn on High Accuracy Location or step near a window and retry.";
      showAlert(fbId, msg, true);
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = origLabel;
      }
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
  );
}

// Re-check automatically when returning to the Chrome PWA during a window
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  const role = getRole();
  if (getToken() && (role === "student" || role === "faculty")) {
    loadGeofenceStatus(role, true);
  }
});

// =========================================================
// 7. ADMIN LEAFLET MAP PICKER & ATTENDANCE VIEWER
// =========================================================
let geoMap = null;
let geoMarker = null;
let geoCircle = null;
let activeGeoViewBatch = "";

function formatHhMmClient(totalMin) {
  const c = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMin)));
  return `${String(Math.floor(c / 60)).padStart(2, "0")}:${String(c % 60).padStart(2, "0")}`;
}

function updateGeoWindowPreview() {
  const s = document.getElementById("geoStartTime").value || "10:00";
  const e = document.getElementById("geoEndTime").value || "17:00";
  const w = Math.max(10, Math.min(180, Number(document.getElementById("geoWindowMin").value) || 60));
  const [sh, sm] = s.split(":").map(Number);
  const [eh, em] = e.split(":").map(Number);
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  const preview = document.getElementById("geoWindowPreview");
  if (!preview) return;
  if (endMin <= startMin) {
    preview.textContent = "⚠️ Class End Time must be later than Start Time.";
    return;
  }
  preview.textContent = `Tracking Windows (IST): Check-In ${formatHhMmClient(startMin)}–${formatHhMmClient(Math.min(startMin + w, endMin))}  |  Check-Out ${formatHhMmClient(Math.max(endMin - w, startMin))}–${formatHhMmClient(endMin)}`;
}

function initOrMoveGeoMap(lat, lng, radiusM) {
  if (!window.L) return;
  const safeLat = Number.isFinite(lat) ? lat : 12.9716;
  const safeLng = Number.isFinite(lng) ? lng : 77.5946;
  const safeRad = Number.isFinite(radiusM) && radiusM >= 30 ? radiusM : 150;
  if (!geoMap) {
    geoMap = L.map("geoPickerMap").setView([safeLat, safeLng], 15);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19,
    }).addTo(geoMap);
    geoMarker = L.marker([safeLat, safeLng], { draggable: true }).addTo(geoMap);
    geoCircle = L.circle([safeLat, safeLng], { radius: safeRad, color: "#6d28d9", fillOpacity: 0.16 }).addTo(geoMap);

    const setFromLatLng = (ll) => {
      document.getElementById("geoLatInput").value = ll.lat.toFixed(6);
      document.getElementById("geoLngInput").value = ll.lng.toFixed(6);
      geoMarker.setLatLng(ll);
      geoCircle.setLatLng(ll);
    };
    geoMap.on("click", (ev) => setFromLatLng(ev.latlng));
    geoMarker.on("dragend", () => setFromLatLng(geoMarker.getLatLng()));
  } else {
    geoMap.setView([safeLat, safeLng], 16);
    geoMarker.setLatLng([safeLat, safeLng]);
    geoCircle.setLatLng([safeLat, safeLng]);
    geoCircle.setRadius(safeRad);
  }
  setTimeout(() => geoMap?.invalidateSize(), 180);
}

function syncMapFromInputs() {
  const lat = parseFloat(document.getElementById("geoLatInput").value);
  const lng = parseFloat(document.getElementById("geoLngInput").value);
  const rad = Number(document.getElementById("geoRadiusInput").value) || 150;
  if (geoCircle) geoCircle.setRadius(Math.max(30, rad));
  if (Number.isFinite(lat) && Number.isFinite(lng) && geoMap && geoMarker) {
    const ll = L.latLng(lat, lng);
    geoMarker.setLatLng(ll);
    geoCircle.setLatLng(ll);
    geoMap.panTo(ll);
  }
}

async function parseGoogleMapsUrl() {
  const raw = document.getElementById("geoMapsUrlInput").value.trim();
  if (!raw) return showAlert("geoModalFeedback", "Paste a Google Maps URL containing coordinates.", true);
  const patterns = [
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,
    /[?&](?:q|query|ll|center)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/i,
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
    /^(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)$/,
  ];
  for (const re of patterns) {
    const m = raw.match(re);
    if (m) {
      const lat = parseFloat(m[1]);
      const lng = parseFloat(m[2]);
      document.getElementById("geoLatInput").value = lat.toFixed(6);
      document.getElementById("geoLngInput").value = lng.toFixed(6);
      initOrMoveGeoMap(lat, lng, Number(document.getElementById("geoRadiusInput").value) || 150);
      showAlert("geoModalFeedback", `Extracted pin: ${lat.toFixed(6)}, ${lng.toFixed(6)}`);
      return;
    }
  }
  // Short Google Maps URL (maps.app.goo.gl / goo.gl) -> resolve via server!
  showAlert("geoModalFeedback", "Resolving short Google Maps link...");
  try {
    const data = await apiFetch("/api/admin/resolve-maps-url", {
      method: "POST",
      body: JSON.stringify({ url: raw }),
    });
    const lat = Number(data.lat);
    const lng = Number(data.lng);
    document.getElementById("geoLatInput").value = lat.toFixed(6);
    document.getElementById("geoLngInput").value = lng.toFixed(6);
    initOrMoveGeoMap(lat, lng, Number(document.getElementById("geoRadiusInput").value) || 150);
    showAlert("geoModalFeedback", `Resolved short link pin: ${lat.toFixed(6)}, ${lng.toFixed(6)}`);
  } catch (err) {
    showAlert("geoModalFeedback", err.message, true);
  }
}

function useAdminCurrentLocation() {
  if (!navigator.geolocation) return showAlert("geoModalFeedback", "Geolocation not supported.", true);
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      document.getElementById("geoLatInput").value = lat.toFixed(6);
      document.getElementById("geoLngInput").value = lng.toFixed(6);
      initOrMoveGeoMap(lat, lng, Number(document.getElementById("geoRadiusInput").value) || 150);
      showAlert("geoModalFeedback", `Pinned your current location (±${Math.round(pos.coords.accuracy)}m).`);
    },
    () => showAlert("geoModalFeedback", "Could not read your current location. Check browser permission.", true),
    { enableHighAccuracy: true, timeout: 12000 }
  );
}

async function openGeofenceModal(batchIdx) {
  const b = adminCache.batches[batchIdx];
  if (!b) return;
  const g = b.geofence || {};
  clearAlert("geoModalFeedback");
  document.getElementById("geoModalTitle").textContent = `📍 Geofence — ${b.name}`;
  document.getElementById("geoBatchName").value = b.name;
  document.getElementById("geoBatchId").value = b.id || "";
  document.getElementById("geoBatchDonor").value = b.donor || "";
  document.getElementById("geoLocationLabel").value = g.location_label || "";
  document.getElementById("geoEnabledToggle").checked = Boolean(g.geo_enabled);
  document.getElementById("geoLatInput").value = g.lat !== null && g.lat !== undefined ? g.lat : "";
  document.getElementById("geoLngInput").value = g.lng !== null && g.lng !== undefined ? g.lng : "";
  document.getElementById("geoRadiusInput").value = g.radius_m || 150;
  document.getElementById("geoStartTime").value = g.class_start_time || "10:00";
  document.getElementById("geoEndTime").value = g.class_end_time || "17:00";
  document.getElementById("geoWindowMin").value = g.window_min || 60;
  document.getElementById("geoSheetUrl").value = g.sheet_url || "";
  document.getElementById("geoRequirePinToggle").checked = Boolean(g.require_pin);
  document.getElementById("geoMapsUrlInput").value = "";

  const activeSet = new Set(String(g.active_days || "Mon,Tue,Wed,Thu,Fri,Sat").split(",").map((d) => d.trim()));
  document.querySelectorAll("#geoDaysRow input[type='checkbox']").forEach((cb) => {
    cb.checked = activeSet.has(cb.value);
  });

  document.getElementById("geofenceModal").classList.remove("hidden");
  updateGeoWindowPreview();
  if (!window.L) {
    try {
      loadCssOnce("https://unpkg.com/leaflet@1.9.4/dist/leaflet.css");
      await loadScriptOnce("https://unpkg.com/leaflet@1.9.4/dist/leaflet.js");
    } catch {
      showAlert("geoModalFeedback", "Map library failed to load. You can still type Lat/Lng manually.", true);
      return;
    }
  }
  initOrMoveGeoMap(
    g.lat !== null && g.lat !== undefined ? Number(g.lat) : 12.9716,
    g.lng !== null && g.lng !== undefined ? Number(g.lng) : 77.5946,
    Number(g.radius_m) || 150
  );
}

function closeGeofenceModal() {
  document.getElementById("geofenceModal").classList.add("hidden");
}

document.getElementById("geoConfigForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  clearAlert("geoModalFeedback");
  const btn = document.getElementById("geoSaveBtn");
  btn.disabled = true;
  btn.textContent = "Saving...";
  const activeDays = [...document.querySelectorAll("#geoDaysRow input[type='checkbox']:checked")].map((cb) => cb.value);
  try {
    const res = await apiFetch("/api/admin/batch-geofence", {
      method: "POST",
      body: JSON.stringify({
        batch_name: document.getElementById("geoBatchName").value,
        batch_id: document.getElementById("geoBatchId").value,
        donor: document.getElementById("geoBatchDonor").value,
        geo_enabled: document.getElementById("geoEnabledToggle").checked,
        location_label: document.getElementById("geoLocationLabel").value.trim(),
        lat: document.getElementById("geoLatInput").value,
        lng: document.getElementById("geoLngInput").value,
        radius_m: Number(document.getElementById("geoRadiusInput").value) || 150,
        class_start_time: document.getElementById("geoStartTime").value || "10:00",
        class_end_time: document.getElementById("geoEndTime").value || "17:00",
        window_min: Number(document.getElementById("geoWindowMin").value) || 60,
        active_days: activeDays,
        sheet_url: document.getElementById("geoSheetUrl").value.trim(),
        require_pin: document.getElementById("geoRequirePinToggle").checked,
      }),
    });
    showAlert("geoModalFeedback", res.message || "Geofence saved!");
    await loadAdminAll();
  } catch (err) {
    showAlert("geoModalFeedback", err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "💾 Save Geofence";
  }
});

async function openGeoAttViewModal(batchIdx) {
  const b = adminCache.batches[batchIdx];
  if (!b) return;
  activeGeoViewBatch = b.name;
  document.getElementById("geoAttViewTitle").textContent = `📍 ${b.name} — GPS Attendance`;
  document.getElementById("geoAttViewDate").value = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  document.getElementById("geoAttViewModal").classList.remove("hidden");
  await refreshGeoAttViewModal();
}

function closeGeoAttViewModal() {
  document.getElementById("geoAttViewModal").classList.add("hidden");
}

async function refreshGeoAttViewModal() {
  if (!activeGeoViewBatch) return;
  const dateVal = document.getElementById("geoAttViewDate").value;
  const bodyEl = document.getElementById("geoAttViewBody");
  bodyEl.innerHTML = `<p style="color:var(--muted);">Loading attendance...</p>`;
  try {
    const data = await apiFetch(`/api/admin/geo-attendance?batch=${encodeURIComponent(activeGeoViewBatch)}&date=${encodeURIComponent(dateVal)}`);
    const fac = data.faculty || [];
    const stu = data.students || [];
    const blocked = data.blocked_attempts || [];
    const rowHtml = (r, isStu = false) => {
      const devBtn = isStu && r.device_bound
        ? `<button type="button" class="btn btn-outline btn-sm" style="padding:2px 6px;font-size:0.7rem;margin-top:3px;" onclick="resetStudentDevice('${escJs(r.user_email)}','${escJs(activeGeoViewBatch)}','admin')">🔄 Reset Device</button>`
        : "";
      return `
      <tr>
        <td><strong>${esc(r.user_name || "—")}</strong><div style="font-size:0.74rem;color:var(--muted);">${esc(r.user_email || "")}</div>${devBtn}</td>
        <td>${r.check_in_at ? `${esc(r.check_in_at.slice(11, 16))} IST${r.check_in_dist_m !== null && r.check_in_dist_m !== undefined ? ` (${r.check_in_dist_m}m)` : ""}` : "—"}</td>
        <td>${r.check_out_at ? `${esc(r.check_out_at.slice(11, 16))} IST${r.check_out_dist_m !== null && r.check_out_dist_m !== undefined ? ` (${r.check_out_dist_m}m)` : ""}` : "—"}</td>
        <td><span class="badge ${attStatusBadgeClass(r.status)}">${esc(r.status || "Absent")}</span></td>
        <td><span class="badge badge-neutral">${esc(r.source || "—")}</span></td>
      </tr>`;
    };
    const blockedHtml = blocked.length
      ? `<div class="alert alert-err show" style="margin:0 0 14px;"><strong>⚠️ ${blocked.length} Blocked Proxy Attempt(s) on ${esc(dateVal)}:</strong><ul style="margin:6px 0 0;padding-left:18px;font-size:0.8rem;">${blocked.map((b) => `<li><strong>${esc(b.user_email)}</strong> [${esc(b.slot)}] — ${esc(b.reason)} <span style="opacity:0.75;">(${esc((b.created_at || "").slice(11, 19))} IST)</span></li>`).join("")}</ul></div>`
      : "";
    bodyEl.innerHTML = `
      ${blockedHtml}
      <h3 style="margin:6px 0 8px;font-size:0.95rem;">👨‍🏫 Faculty</h3>
      <div class="table-wrap" style="margin-bottom:16px;">
        <table class="data-table"><thead><tr><th>Name</th><th>Check-In</th><th>Check-Out</th><th>Status</th><th>Source</th></tr></thead>
          <tbody>${fac.length ? fac.map((r) => rowHtml(r, false)).join("") : `<tr><td colspan="5" style="color:var(--muted);">No faculty GPS check-in for ${esc(dateVal)}.</td></tr>`}</tbody>
        </table>
      </div>
      <h3 style="margin:6px 0 8px;font-size:0.95rem;">🎓 Students (${stu.length})</h3>
      <div class="table-wrap">
        <table class="data-table"><thead><tr><th>Name</th><th>Check-In</th><th>Check-Out</th><th>Status</th><th>Source</th></tr></thead>
          <tbody>${stu.length ? stu.map((r) => rowHtml(r, true)).join("") : `<tr><td colspan="5" style="color:var(--muted);">No students in this batch.</td></tr>`}</tbody>
        </table>
      </div>`;
  } catch (err) {
    bodyEl.innerHTML = `<div class="alert alert-err show">${esc(err.message)}</div>`;
  }
}

// =========================================================
// 8. ANTI-PROXY DEVICE BINDING (Dual localStorage + IndexedDB)
// =========================================================
const DEVICE_LS_KEY = "ql_device_id";
const DEVICE_IDB_NAME = "ql_portal_meta";
const DEVICE_IDB_STORE = "kv";

function openDeviceMetaDb() {
  return new Promise((resolve) => {
    if (!window.indexedDB) return resolve(null);
    try {
      const req = indexedDB.open(DEVICE_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(DEVICE_IDB_STORE)) {
          req.result.createObjectStore(DEVICE_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbDeviceGet() {
  const db = await openDeviceMetaDb();
  if (!db) return "";
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DEVICE_IDB_STORE, "readonly");
      const req = tx.objectStore(DEVICE_IDB_STORE).get(DEVICE_LS_KEY);
      req.onsuccess = () => resolve(typeof req.result === "string" ? req.result : "");
      req.onerror = () => resolve("");
    } catch {
      resolve("");
    }
  });
}

async function idbDeviceSet(val) {
  const db = await openDeviceMetaDb();
  if (!db) return;
  try {
    const tx = db.transaction(DEVICE_IDB_STORE, "readwrite");
    tx.objectStore(DEVICE_IDB_STORE).put(val, DEVICE_LS_KEY);
  } catch { /* ignore */ }
}

async function getOrCreateDeviceId() {
  let lsId = "";
  try { lsId = localStorage.getItem(DEVICE_LS_KEY) || ""; } catch {}
  const idbId = await idbDeviceGet();
  let finalId = lsId || idbId;
  if (!finalId || finalId.length < 12) {
    finalId = (crypto.randomUUID ? crypto.randomUUID() : `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`);
  }
  if (lsId !== finalId) {
    try { localStorage.setItem(DEVICE_LS_KEY, finalId); } catch {}
  }
  if (idbId !== finalId) {
    await idbDeviceSet(finalId);
  }
  return finalId;
}

function getDeviceLabel() {
  const ua = navigator.userAgent || "";
  if (/android/i.test(ua)) return "Android Chrome";
  if (/iphone|ipad/i.test(ua)) return "iPhone/iPad";
  if (/windows/i.test(ua)) return "Windows Browser";
  if (/macintosh/i.test(ua)) return "Mac Browser";
  return "Web Browser";
}

async function resetStudentDevice(email, batchName, contextRole) {
  if (!confirm(`Reset bound phone for ${email}?\n\nTheir next verified GPS check-in will permanently bind their new phone.`)) return;
  try {
    const res = await apiFetch("/api/admin/reset-device", {
      method: "POST",
      body: JSON.stringify({ email, batch_name: batchName }),
    });
    if (contextRole === "faculty") {
      showAlert("facAttFeedback", res.message || "Device reset!");
      await loadAttendanceRoster();
    } else {
      await refreshGeoAttViewModal();
    }
  } catch (err) {
    alert("Reset failed: " + err.message);
  }
}

