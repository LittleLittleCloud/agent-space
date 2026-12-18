// Feeding space type: the family album (grid by the baby's age, upload, full-size viewer, edit, delete and download).
// Photos and videos are platform blobs. Photos go to /api/spaces/:id/blobs in one request; videos go up in parts
// (/blobs/uploads), with a cover frame this page takes itself. add_photos then records them.
import { $, $$, LOCALE, clock, confirmDialog, esc, icon, openSheet, t, th, toast, toastError, tool } from "../lib.js";

const f = (key, vars) => t(`types.feeding.${key}`, vars);
const fh = (key, vars) => th(`types.feeding.${key}`, vars);
const RANK = { viewer: 0, member: 1, admin: 2, owner: 3 };

/** Same as the server's add_photos limit. */
const MAX_PER_UPLOAD = 20;
/** Photos this large are shrunk in the browser first, only to save data; the server always re-encodes. */
const SHRINK_OVER_BYTES = 15 * 1024 * 1024;
const SHRINK_LONG_EDGE = 2560;
const PAGE = 60;
/** Same as the server's BLOB_LIMITS.videoBytes. */
const MAX_VIDEO_MB = 500;
/** Long edge of the cover frame taken from a video. */
const POSTER_LONG_EDGE = 1600;
/** The "Videos" chip in the filter row; every other value is a milestone key. */
const VIDEOS = "__videos";

const milestoneName = (key) => {
  const name = f(`milestone.${key}`);
  return name.startsWith("types.feeding.") ? key : name;
};

/** Album section for a photo: the baby's age then, or the month when there is no birth date. */
function groupOf(photo) {
  const age = photo.babyAge;
  if (!age) {
    const month = photo.takenAt.slice(0, 7);
    return { key: month, label: new Date(`${month}-01T00:00:00Z`).toLocaleDateString(LOCALE, { timeZone: "UTC", year: "numeric", month: "long" }) };
  }
  const { months, totalDays } = age;
  if (totalDays < 7) return { key: "w0", label: f("album.group.week") };
  if (months === 0) return { key: "m0", label: f("album.group.month0") };
  if (months === 1) return { key: "m1", label: f("album.group.month1") };
  if (months < 12) return { key: `m${months}`, label: f("album.group.months", { n: months }) };
  const y = Math.floor(months / 12);
  const m = months % 12;
  const label = m ? f("album.group.yearMonths", { y, m }) : f(y === 1 ? "album.group.year" : "album.group.years", { y });
  return { key: `m${months}`, label };
}

const ageText = (age) => (!age ? "" : age.months === 0 ? f("album.ageD", { d: age.totalDays + 1 }) : f("album.ageMD", { m: age.months, d: age.days }));

const longDate = (takenAt) =>
  `${new Date(`${takenAt.slice(0, 10)}T00:00:00Z`).toLocaleDateString(LOCALE, { timeZone: "UTC", year: "numeric", month: "long", day: "numeric", weekday: "short" })} ${clock(takenAt)}`;

/** "YYYY-MM-DDTHH:MM" of an instant in the space's time zone, the form the tools take. */
function spaceLocal(ms, timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Shrinks a very large photo to save data. Re-encoding drops its EXIF time, so the file's date stands in. */
async function prepare(file, timeZone) {
  if (file.size <= SHRINK_OVER_BYTES || typeof createImageBitmap !== "function") return { body: file };
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, SHRINK_LONG_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const body = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), "image/jpeg", 0.9));
    return { body, takenAt: file.lastModified ? spaceLocal(file.lastModified, timeZone) : undefined };
  } catch {
    return { body: file };
  }
}

async function send(url, init) {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data?.error?.message ?? t("common.requestFailed", { status: res.status }));
    error.status = res.status;
    throw error;
  }
  return data;
}

async function uploadBlob(spaceId, body) {
  const data = await send(`/api/spaces/${spaceId}/blobs`, { method: "POST", headers: { "content-type": body.type || "application/octet-stream" }, body });
  return data.blobId;
}

const isVideo = (file) => file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm)$/i.test(file.name);

/** Waits for `event` on `target`, failing after `ms`. */
const once = (target, event, ms) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    target.addEventListener(event, () => (clearTimeout(timer), resolve()), { once: true });
    target.addEventListener("error", () => (clearTimeout(timer), reject(new Error("decode"))), { once: true });
  });

/** The frame a video element shows now, as a JPEG for a cover; null when it has none to give. */
async function frameToJpeg(video) {
  if (!video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, POSTER_LONG_EDGE / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
}

/** Resolves once `video` has painted a frame (or after `ms`, rather than never). */
function painted(video, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => (clearTimeout(timer), resolve());
    if (typeof video.requestVideoFrameCallback === "function") video.requestVideoFrameCallback(done);
    else video.addEventListener("timeupdate", () => video.currentTime > 0 && done());
  });
}

/**
 * A JPEG of a frame near the start of a video, for its cover; null when this
 * browser can't decode it. iOS Safari loads no frames for a video that is not
 * in the page and not playing, so the element goes in the page (out of sight)
 * and plays muted for a moment, which phones allow without a tap.
 */
async function captureFrame(file) {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.setAttribute("muted", "");
  video.setAttribute("playsinline", "");
  video.preload = "auto";
  video.style.cssText = "position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1";
  document.body.append(video);
  try {
    video.src = url;
    await once(video, "loadedmetadata", 15000);
    const frame = painted(video, 4000);
    await video.play().catch(() => undefined);
    await frame;
    video.pause();
    // Skip a black first frame: a moment in, as long as the browser can seek there.
    const at = Math.min(0.5, (Number.isFinite(video.duration) ? video.duration : 1) / 10);
    if (video.currentTime < at) {
      const seeked = once(video, "seeked", 4000).catch(() => undefined);
      video.currentTime = at;
      await seeked;
    }
    return await frameToJpeg(video);
  } catch {
    return null;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
    URL.revokeObjectURL(url);
  }
}

/** Uploads a video in parts; `onBytes(n)` is told as each part lands. Returns the staged blob. */
async function uploadVideo(spaceId, file, onBytes) {
  if (file.size > MAX_VIDEO_MB * 1024 * 1024) throw new Error(f("album.videoTooBig", { mb: MAX_VIDEO_MB }));
  const json = { "content-type": "application/json" };
  const start = await send(`/api/spaces/${spaceId}/blobs/uploads`, { method: "POST", headers: json, body: JSON.stringify({ bytes: file.size }) });
  const base = `/api/spaces/${spaceId}/blobs/uploads/${start.blobId}`;
  const parts = [];
  for (let n = 1; n <= start.parts; n++) {
    const chunk = file.slice((n - 1) * start.partBytes, Math.min(file.size, n * start.partBytes));
    // A dropped connection on a phone shouldn't lose the whole video: retry the part.
    for (let attempt = 1; ; attempt++) {
      try {
        const part = await send(`${base}/parts/${n}?uploadId=${encodeURIComponent(start.uploadId)}`, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream" },
          body: chunk,
        });
        parts.push({ partNumber: part.partNumber, etag: part.etag });
        break;
      } catch (error) {
        if (attempt >= 3 || (error.status && error.status < 500)) throw error;
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
    onBytes(chunk.size);
  }
  return send(`${base}/complete`, { method: "POST", headers: json, body: JSON.stringify({ uploadId: start.uploadId, parts }) });
}

/** "1:05" of a length in ms. */
const duration = (ms) => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60));
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm.padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
};

/** Runs `work` over items, `limit` at a time; returns { value } or { error } per item, in order. */
async function pool(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { value: await work(items[i], i) };
      } catch (error) {
        results[i] = { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

export function renderAlbum(ctx) {
  const { spaceId, you, root, space } = ctx;
  const canWrite = RANK[you.role] >= RANK.member;
  const isAdmin = RANK[you.role] >= RANK.admin;
  const params = new URLSearchParams(location.search);
  const askedToUpload = params.has("upload");
  // From the home page's latest photos: open that photo once the grid has loaded.
  let openPhoto = params.get("photo");
  // From a first-time to-do: show its photos, and link new uploads to it.
  const linkTo = /^first_[a-z_]+$/.test(params.get("milestone") ?? "") ? params.get("milestone") : null;
  const canEdit = (photo) => photo.uploadedByYou || isAdmin;

  const picker = (cls, label) =>
    `<label class="btn ${cls} al-pick">${icon("plus", 18)}<span>${esc(label)}</span><input type="file" accept="image/*,video/*" multiple hidden data-pick /></label>`;
  root.innerHTML = `<div class="stack">
    <div class="page-head"><div><h1>${fh("view.album")}</h1><p class="sub">${fh("album.subtitle")}</p></div>
      ${canWrite ? picker("", f("album.upload")) : ""}</div>
    ${canWrite && askedToUpload ? `<section class="card stack-sm al-hint"><p>${linkTo ? fh("album.uploadHintMilestone", { what: milestoneName(linkTo) }) : fh("album.uploadHint")}</p>${picker("lg block", f("album.upload"))}</section>` : ""}
    <p class="status al-progress" role="status" hidden></p>
    <div class="al-filter" id="al-filter" role="radiogroup" aria-label="${fh("album.milestone")}"></div>
    <div id="al-grid" class="stack"><div class="skeleton" style="height:240px"></div></div>
    <button type="button" class="btn secondary block" id="al-more" hidden>${fh("album.more")}</button>
  </div>`;

  let photos = [];
  let cursor = null;
  let filter = linkTo;
  let milestoneKeys = [];
  let busy = false;
  /** Videos this page has already tried to give a cover. */
  const covered = new Set();

  async function fetchPage(after, limit = PAGE) {
    const by = filter === VIDEOS ? { media: "video" } : filter ? { milestoneKey: filter } : {};
    return tool(spaceId, "list_photos", { limit, ...(after ? { cursor: after } : {}), ...by });
  }

  function drawFilter() {
    const box = $("#al-filter");
    const options = [[null, f("album.all")], [VIDEOS, f("album.videos")], ...milestoneKeys.map((k) => [k, milestoneName(k)])];
    box.innerHTML = options
      .map(([key, label]) => `<button type="button" role="radio" class="chip" data-key="${esc(key ?? "")}" aria-checked="${key === filter}">${esc(label)}</button>`)
      .join("");
    $$("button", box).forEach((b) =>
      b.addEventListener("click", () => {
        filter = b.dataset.key || null;
        drawFilter();
        reload().catch(toastError);
      }),
    );
  }

  function drawGrid() {
    const grid = $("#al-grid");
    if (!photos.length) {
      grid.innerHTML = `<section class="card"><p class="muted">${fh(filter ? "album.emptyFilter" : canWrite ? "album.empty" : "album.emptyViewer")}</p></section>`;
    } else {
      const sections = [];
      let current = null;
      photos.forEach((p, i) => {
        const g = groupOf(p);
        if (!current || current.key !== g.key) {
          current = { ...g, cells: [] };
          sections.push(current);
        }
        const video = p.media === "video";
        const label = [video ? f("album.video") : "", p.caption, longDate(p.takenAt)].filter(Boolean).join(" · ");
        current.cells.push(`<button type="button" class="al-cell" data-i="${i}" aria-label="${esc(label)}">
          ${p.urls.thumb ? `<img src="${esc(p.urls.thumb)}" alt="" loading="lazy" decoding="async" />` : `<span class="al-noposter">${icon("play", 30)}</span>`}
          ${video ? `<span class="al-play">${icon("play", 12)}${p.durationMs ? esc(duration(p.durationMs)) : ""}</span>` : ""}
          ${p.milestoneKey ? `<span class="al-badge">${esc(milestoneName(p.milestoneKey))}</span>` : ""}</button>`);
      });
      grid.innerHTML = sections
        .map((s) => `<section class="stack-sm"><h2 class="group-title">${esc(s.label)}</h2><div class="al-grid">${s.cells.join("")}</div></section>`)
        .join("");
      $$(".al-cell", grid).forEach((cell) => cell.addEventListener("click", () => openViewer(Number(cell.dataset.i))));
    }
    $("#al-more").hidden = !cursor;
  }

  async function reload() {
    // Keep as many photos on screen as were loaded, so a background refresh doesn't collapse the grid.
    const page = await fetchPage(null, Math.min(100, Math.max(PAGE, photos.length)));
    photos = page.photos;
    cursor = page.nextCursor;
    if (!milestoneKeys.length) {
      milestoneKeys = page.milestoneKeys ?? [];
      drawFilter();
    }
    drawGrid();
  }

  $("#al-more").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      const page = await fetchPage(cursor);
      photos = photos.concat(page.photos);
      cursor = page.nextCursor;
      drawGrid();
    } catch (error) {
      toastError(error);
    } finally {
      e.target.disabled = false;
    }
  });

  // Upload -------------------------------------------------------------------

  const progress = (text) => {
    const line = $(".al-progress");
    line.hidden = !text;
    line.textContent = text ?? "";
  };

  async function upload(files) {
    if (!files.length || busy) return;
    busy = true;
    if (files.length > MAX_PER_UPLOAD) toast(f("album.tooMany", { n: MAX_PER_UPLOAD }));
    const chosen = files.slice(0, MAX_PER_UPLOAD);
    let done = 0;
    // Videos can take minutes: show how much of all the chosen files has gone up.
    const total = chosen.reduce((n, file) => n + file.size, 0);
    let sent = 0;
    const hasVideo = chosen.some(isVideo);
    const report = () =>
      progress(hasVideo ? f("album.uploadingPct", { done, n: chosen.length, pct: Math.min(99, Math.floor((sent / total) * 100)) }) : f("album.uploading", { done, n: chosen.length }));
    report();
    try {
      const results = await pool(chosen, 3, async (file) => {
        if (isVideo(file)) {
          const poster = await captureFrame(file);
          const posterBlobId = poster ? await uploadBlob(spaceId, poster).catch(() => null) : null;
          const view = await uploadVideo(spaceId, file, (n) => {
            sent += n;
            report();
          });
          done++;
          report();
          // A file without a recorded time (WebM, some exports) is dated by when it was saved.
          const takenAt = !view.takenAt && file.lastModified ? spaceLocal(file.lastModified, space.timezone) : undefined;
          return { blobId: view.blobId, ...(posterBlobId ? { posterBlobId } : {}), ...(takenAt ? { takenAt } : {}) };
        }
        const { body, takenAt } = await prepare(file, space.timezone);
        const blobId = await uploadBlob(spaceId, body);
        sent += file.size;
        done++;
        report();
        return { blobId, ...(takenAt ? { takenAt } : {}) };
      });
      const ok = results.filter((r) => r.value).map((r) => r.value);
      const failed = results.filter((r) => r.error);
      if (ok.length) {
        progress(f("album.saving"));
        const tagged = askedToUpload && linkTo && $(".al-hint");
        await tool(spaceId, "add_photos", { photos: tagged ? ok.map((p) => ({ ...p, milestoneKey: linkTo })) : ok });
        filter = tagged ? linkTo : null;
        drawFilter();
        await reload();
      }
      const added = ok.length ? (ok.length === 1 ? f("album.addedOne") : f("album.added", { n: ok.length })) : "";
      // One toast: a failure message would otherwise replace the one with Undo.
      if (failed.length) toast([added, f("album.failed", { n: failed.length, reason: failed[0].error.message })].filter(Boolean).join(" · "), { error: true, timeout: 10000 });
      else if (ok.length) toast(added, { action: t("common.undo"), onAction: undo });
      $(".al-hint")?.remove();
    } catch (error) {
      toastError(error);
    } finally {
      busy = false;
      progress(null);
    }
  }

  $$("[data-pick]", root).forEach((input) =>
    input.addEventListener("change", () => {
      const files = [...input.files];
      input.value = "";
      upload(files);
    }),
  );

  async function undo() {
    try {
      await tool(spaceId, "undo_last");
      toast(t("common.undone"), { timeout: 2500 });
      await reload();
    } catch (error) {
      toastError(error);
    }
  }

  // Viewer -------------------------------------------------------------------

  function openViewer(start) {
    let index = start;
    const dialog = document.createElement("dialog");
    dialog.className = "al-viewer";
    dialog.innerHTML = `<div class="al-stage">
        <img alt="" />
        <video controls playsinline preload="metadata" hidden></video>
        <button type="button" class="al-nav prev" aria-label="${fh("album.prev")}">${icon("chevronRight", 26)}</button>
        <button type="button" class="al-nav next" aria-label="${fh("album.next")}">${icon("chevronRight", 26)}</button>
        <button type="button" class="icon-btn al-close" aria-label="${th("common.close")}">${icon("close", 20)}</button>
      </div>
      <div class="al-info" aria-live="polite"></div>`;
    document.body.append(dialog);
    const img = $("img", dialog);
    const player = $("video", dialog);
    const info = $(".al-info", dialog);
    const stopVideo = () => {
      player.pause();
      player.removeAttribute("src");
      player.removeAttribute("poster");
      player.load();
    };

    // A video without a cover (its uploader's phone couldn't take one) gets one from the first frame shown here.
    // Desktop browsers load a frame on their own; phones once it plays.
    const coverFromPlayer = (p) => {
      if (!canWrite || p.urls.thumb || covered.has(p.id)) return;
      const current = () => photos[index]?.id === p.id && player.currentSrc.endsWith(p.urls.video);
      const save = async () => {
        if (covered.has(p.id) || !current() || player.readyState < 2) return;
        covered.add(p.id);
        await painted(player, 1000);
        if (!current()) return covered.delete(p.id);
        try {
          const jpeg = await frameToJpeg(player);
          if (!jpeg) return;
          const { photo } = await tool(spaceId, "set_video_poster", { photoId: p.id, posterBlobId: await uploadBlob(spaceId, jpeg) });
          const i = photos.findIndex((q) => q.id === p.id);
          if (i >= 0) photos[i] = photo;
          drawGrid();
        } catch (error) {
          console.warn("video cover not saved", error);
        }
      };
      player.addEventListener("loadeddata", save, { once: true });
      player.addEventListener("playing", save, { once: true });
    };

    const show = (i) => {
      index = (i + photos.length) % photos.length;
      const p = photos[index];
      const video = p.media === "video";
      stopVideo();
      img.hidden = video;
      player.hidden = !video;
      if (video) {
        if (p.urls.display) player.poster = p.urls.display;
        player.src = p.urls.video;
        player.setAttribute("aria-label", p.caption ?? f("album.video"));
        img.removeAttribute("src");
        coverFromPlayer(p);
      } else {
        img.src = p.urls.display;
        img.alt = p.caption ?? "";
      }
      $(".prev", dialog).hidden = $(".next", dialog).hidden = photos.length < 2;
      info.innerHTML = `<div class="spread">
          <div class="stack-sm" style="gap:2px;min-width:0">
            <strong>${esc(longDate(p.takenAt))}</strong>
            <span class="small">${esc([ageText(p.babyAge), f("album.by", { who: p.uploadedBy ?? "—" })].filter(Boolean).join(" · "))}</span>
          </div>
          <span class="small al-count">${fh("album.photoOf", { i: index + 1, n: photos.length })}</span>
        </div>
        ${p.milestoneKey ? `<span class="chip ok">${esc(milestoneName(p.milestoneKey))}</span>` : ""}
        ${p.caption ? `<p class="al-caption">${esc(p.caption)}</p>` : ""}
        <div class="row">
          <a class="btn sm secondary" href="${esc(p.urls.download)}" download>${icon("download", 16)}${fh("album.download")}</a>
          ${
            canEdit(p)
              ? `<button type="button" class="btn sm secondary" data-edit>${fh("album.edit")}</button>
                <button type="button" class="btn sm danger" data-delete>${icon("trash", 16)}${fh(video ? "album.deleteVideo" : "album.delete")}</button>`
              : ""
          }
        </div>`;
      $("[data-edit]", info)?.addEventListener("click", () => editPhoto(p));
      $("[data-delete]", info)?.addEventListener("click", () => deletePhoto(p));
      // Warm the neighbours so swiping feels instant.
      for (const n of [index - 1, index + 1]) {
        const q = photos[(n + photos.length) % photos.length];
        if (q?.urls.display) new Image().src = q.urls.display;
      }
    };

    const editPhoto = (p) => {
      openSheet({
        title: f(p.media === "video" ? "album.editTitleVideo" : "album.editTitle"),
        submitLabel: f("album.save"),
        body: `<label class="field">${fh("album.caption")}<textarea name="caption" rows="3" maxlength="500" placeholder="${fh("album.captionPlaceholder")}">${esc(p.caption ?? "")}</textarea></label>
          <label class="field">${fh("album.takenAt")}<input type="datetime-local" name="takenAt" value="${esc(p.takenAt.replace(" ", "T"))}" required /></label>
          <label class="field">${fh("album.milestone")}<select name="milestoneKey">
            <option value="">${fh("album.noMilestone")}</option>
            ${milestoneKeys.map((k) => `<option value="${esc(k)}" ${k === p.milestoneKey ? "selected" : ""}>${esc(milestoneName(k))}</option>`).join("")}
          </select></label>`,
        onSubmit: async (form) => {
          const data = new FormData(form);
          const input = { photoId: p.id };
          const caption = String(data.get("caption") ?? "").trim();
          if (caption !== (p.caption ?? "")) input.caption = caption || null;
          const takenAt = String(data.get("takenAt") ?? "");
          if (takenAt && takenAt !== p.takenAt.replace(" ", "T")) input.takenAt = takenAt;
          const milestoneKey = String(data.get("milestoneKey") ?? "") || null;
          if (milestoneKey !== p.milestoneKey) input.milestoneKey = milestoneKey;
          if (Object.keys(input).length === 1) return;
          const { photo } = await tool(spaceId, "update_photo", input);
          photos[index] = photo;
          toast(t("common.saved"), { timeout: 2500 });
          show(index);
          drawGrid();
        },
      });
    };

    const deletePhoto = async (p) => {
      const video = p.media === "video";
      const title = f(video ? "album.deleteVideo" : "album.delete");
      if (!(await confirmDialog({ title, body: f(video ? "album.deleteVideoConfirm" : "album.deleteConfirm"), confirmLabel: t("common.delete"), danger: true }))) return;
      try {
        await tool(spaceId, "delete_photo", { photoId: p.id });
        dialog.close();
        await reload();
        toast(f(video ? "album.deletedVideo" : "album.deleted"), { action: t("common.undo"), onAction: undo });
      } catch (error) {
        toastError(error);
      }
    };

    $(".prev", dialog).addEventListener("click", () => show(index - 1));
    $(".next", dialog).addEventListener("click", () => show(index + 1));
    $(".al-close", dialog).addEventListener("click", () => dialog.close());
    dialog.addEventListener("keydown", (e) => {
      // Arrow keys on the player seek it.
      if (e.target.closest?.("input, textarea, select, video")) return;
      if (e.key === "ArrowLeft") show(index - 1);
      if (e.key === "ArrowRight") show(index + 1);
    });
    // Swipe left / right on the photo.
    let startX = null;
    let startY = null;
    const stage = $(".al-stage", dialog);
    stage.addEventListener("pointerdown", (e) => {
      // Dragging on the player scrubs it rather than turning the page.
      if (e.target === player) return;
      startX = e.clientX;
      startY = e.clientY;
    });
    stage.addEventListener("pointerup", (e) => {
      if (startX === null) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      startX = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) show(index + (dx < 0 ? 1 : -1));
    });
    dialog.addEventListener("close", () => {
      stopVideo();
      dialog.remove();
    });
    show(index);
    dialog.showModal();
  }

  return {
    async refresh() {
      // Don't redraw under an open viewer or an upload in progress.
      if (busy || $("dialog.al-viewer[open]")) return;
      await reload();
      if (openPhoto) {
        const index = photos.findIndex((p) => p.id === openPhoto);
        openPhoto = null;
        const url = new URL(location.href);
        url.searchParams.delete("photo");
        history.replaceState(history.state, "", url);
        if (index >= 0) openViewer(index);
      }
    },
  };
}
