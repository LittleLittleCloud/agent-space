// Feeding space type: the family album (grid by the baby's age, upload, full-size viewer, edit and delete).
// Photos are platform blobs; this page uploads them to /api/spaces/:id/blobs and records them with add_photos.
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

async function uploadBlob(spaceId, body) {
  const res = await fetch(`/api/spaces/${spaceId}/blobs`, {
    method: "POST",
    headers: { "content-type": body.type || "application/octet-stream" },
    body,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? t("common.requestFailed", { status: res.status }));
  return data.blobId;
}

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
    `<label class="btn ${cls} al-pick">${icon("plus", 18)}<span>${esc(label)}</span><input type="file" accept="image/*" multiple hidden data-pick /></label>`;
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

  async function fetchPage(after, limit = PAGE) {
    return tool(spaceId, "list_photos", { limit, ...(after ? { cursor: after } : {}), ...(filter ? { milestoneKey: filter } : {}) });
  }

  function drawFilter() {
    const box = $("#al-filter");
    const options = [[null, f("album.all")], ...milestoneKeys.map((k) => [k, milestoneName(k)])];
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
        current.cells.push(`<button type="button" class="al-cell" data-i="${i}" aria-label="${esc([p.caption, longDate(p.takenAt)].filter(Boolean).join(" · "))}">
          <img src="${esc(p.urls.thumb)}" alt="" loading="lazy" decoding="async" />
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
    progress(f("album.uploading", { done, n: chosen.length }));
    try {
      const results = await pool(chosen, 3, async (file) => {
        const { body, takenAt } = await prepare(file, space.timezone);
        const blobId = await uploadBlob(spaceId, body);
        progress(f("album.uploading", { done: ++done, n: chosen.length }));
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
        <button type="button" class="al-nav prev" aria-label="${fh("album.prev")}">${icon("chevronRight", 26)}</button>
        <button type="button" class="al-nav next" aria-label="${fh("album.next")}">${icon("chevronRight", 26)}</button>
        <button type="button" class="icon-btn al-close" aria-label="${th("common.close")}">${icon("close", 20)}</button>
      </div>
      <div class="al-info" aria-live="polite"></div>`;
    document.body.append(dialog);
    const img = $("img", dialog);
    const info = $(".al-info", dialog);

    const show = (i) => {
      index = (i + photos.length) % photos.length;
      const p = photos[index];
      img.src = p.urls.display;
      img.alt = p.caption ?? "";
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
        ${
          canEdit(p)
            ? `<div class="row"><button type="button" class="btn sm secondary" data-edit>${fh("album.edit")}</button>
                <button type="button" class="btn sm danger" data-delete>${icon("trash", 16)}${fh("album.delete")}</button></div>`
            : ""
        }`;
      $("[data-edit]", info)?.addEventListener("click", () => editPhoto(p));
      $("[data-delete]", info)?.addEventListener("click", () => deletePhoto(p));
      // Warm the neighbours so swiping feels instant.
      for (const n of [index - 1, index + 1]) {
        const q = photos[(n + photos.length) % photos.length];
        if (q) new Image().src = q.urls.display;
      }
    };

    const editPhoto = (p) => {
      openSheet({
        title: f("album.editTitle"),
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
      if (!(await confirmDialog({ title: f("album.delete"), body: f("album.deleteConfirm"), confirmLabel: t("common.delete"), danger: true }))) return;
      try {
        await tool(spaceId, "delete_photo", { photoId: p.id });
        dialog.close();
        await reload();
        toast(f("album.deleted"), { action: t("common.undo"), onAction: undo });
      } catch (error) {
        toastError(error);
      }
    };

    $(".prev", dialog).addEventListener("click", () => show(index - 1));
    $(".next", dialog).addEventListener("click", () => show(index + 1));
    $(".al-close", dialog).addEventListener("click", () => dialog.close());
    dialog.addEventListener("keydown", (e) => {
      if (e.target.closest?.("input, textarea, select")) return;
      if (e.key === "ArrowLeft") show(index - 1);
      if (e.key === "ArrowRight") show(index + 1);
    });
    // Swipe left / right on the photo.
    let startX = null;
    let startY = null;
    const stage = $(".al-stage", dialog);
    stage.addEventListener("pointerdown", (e) => {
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
    dialog.addEventListener("close", () => dialog.remove());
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
