import "./style.css";
import { sanitizePdf } from "./engine.js";
import { createZip, folderEntries, downloadable, safeSegment, pdfName } from "./archive.js";

const $ = (id) => document.getElementById(id);
const icons = {
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
  shield:
    '<path d="M12 2 20 5v7c0 5-4 8-8 10-4-2-8-5-8-10V5z"/><path d="m8 12 3 3 5-6"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7h.01"/>',
  settings:
    '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2" fill="white"/><circle cx="15" cy="12" r="2" fill="white"/><circle cx="10" cy="18" r="2" fill="white"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
};
const svg = (name) =>
  '<svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true">' +
  (icons[name] || icons.file) +
  "</svg>";
document
  .querySelectorAll("[data-icon]")
  .forEach((e) => (e.innerHTML = svg(e.dataset.icon)));
const fmt = (n) =>
  n < 1024 * 1024
    ? (n / 1024).toFixed(1) + " KiB"
    : (n / 1024 / 1024).toFixed(2) + " MiB";
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
let queue = [],
  results = [],
  busy = false,
  controller,
  preset = "balanced",
  sequence = 0;
let objectUrls = [];
function url(blob) {
  const u = URL.createObjectURL(blob);
  objectUrls.push(u);
  return u;
}
function release() {
  for (const u of objectUrls) URL.revokeObjectURL(u);
  objectUrls = [];
}
function notice(msg) {
  const n = el("div", "notice", msg);
  $("notices").append(n);
}
function modeHint() {
  const mode = $("mode").value;
  $("modeHint").textContent =
    mode === "hybrid"
      ? "Gunakan teks sumber bila tersedia, lalu OCR jika diperlukan. Teks tersembunyi sumber dapat ikut tersalin."
      : mode === "ocr"
        ? "Buat teks dari tampilan halaman saja. Lebih menyeluruh tetapi lebih lambat."
        : "Buat PDF gambar tanpa lapisan teks; hasil tidak searchable.";
  $("lang").disabled = busy || mode === "image";
  $("strict").disabled = busy || mode === "image";
}
function refresh() {
  $("count").textContent = queue.length + " file";
  $("queueEmpty").hidden = queue.length > 0;
  $("queue").replaceChildren();
  for (const item of queue) {
    const row = el("div", "queue-item");
    const icon = el("span", "file-icon");
    icon.innerHTML = svg("file");
    const desc = el("div", "file-name");
    desc.append(
      el("strong", "", item.relativePath || item.file.name),
      el("small", "", fmt(item.file.size) + " · " + item.state),
    );
    const remove = el("button", "remove");
    remove.type = "button";
    remove.title = "Hapus " + item.file.name;
    remove.setAttribute("aria-label", remove.title);
    remove.innerHTML = svg("x");
    remove.disabled = busy;
    remove.onclick = () => {
      queue = queue.filter((q) => q.id !== item.id);
      refresh();
    };
    row.append(icon, desc, remove);
    $("queue").append(row);
  }
  $("start").disabled = busy || queue.length === 0;
  $("choose").disabled = busy;
  $("fileInput").disabled = busy;
  $("chooseFolder").disabled = busy || !("webkitdirectory" in $("folderInput"));
  $("folderInput").disabled = busy;
  $("clear").disabled = busy || (!queue.length && !results.length);
  $("cancel").hidden = !busy;
  $("mode").disabled = busy;
  $("limit").disabled = busy;
  $("signed").disabled = busy;
  document.querySelectorAll("[data-preset]").forEach((b) => {
    b.disabled = busy;
    b.classList.toggle("selected", b.dataset.preset === preset);
    b.setAttribute("aria-pressed", String(b.dataset.preset === preset));
  });
  modeHint();
}
function addFiles(files, fromFolder = false) {
  if (busy) return;
  $("notices").replaceChildren();
  let ignored = 0;
  for (const f of files) {
    const relativePath = fromFolder ? f.webkitRelativePath : "";
    const folder = relativePath.includes("/") ? relativePath.split("/")[0] : "";
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") {
      if (fromFolder) ignored++;
      else notice(f.name + ": bukan file PDF.");
      continue;
    }
    if (f.size > 100 * 1024 * 1024) {
      notice(f.name + ": melebihi 100 MiB.");
      continue;
    }
    if (
      queue.some(
        (q) =>
          (q.relativePath || q.file.name) === (relativePath || f.name) &&
          q.file.size === f.size &&
          q.file.lastModified === f.lastModified,
      )
    ) {
      notice((relativePath || f.name) + ": sudah ada di antrean.");
      continue;
    }
    if (queue.length >= 25) {
      notice("Maksimal 25 file dalam satu antrean.");
      break;
    }
    queue.push({ id: ++sequence, file: f, folder, relativePath, state: "Menunggu" });
  }
  if (ignored) notice(ignored + " file selain PDF diabaikan.");
  refresh();
}
$("choose").onclick = (e) => {
  e.stopPropagation();
  $("fileInput").click();
};
$("chooseFolder").onclick = (e) => {
  e.stopPropagation();
  $("folderInput").click();
};
$("drop").onclick = (e) => {
  if (!busy && !e.target.closest("button")) $("fileInput").click();
};
$("drop").onkeydown = (e) => {
  if (!busy && e.target === $("drop") && ["Enter", " "].includes(e.key)) {
    e.preventDefault();
    $("fileInput").click();
  }
};
$("fileInput").onchange = (e) => {
  addFiles(e.target.files);
  e.target.value = "";
};
$("folderInput").onchange = (e) => {
  addFiles(e.target.files, true);
  e.target.value = "";
};
$("drop").ondragover = (e) => {
  e.preventDefault();
  if (!busy) $("drop").classList.add("drag");
};
$("drop").ondragleave = () => $("drop").classList.remove("drag");
$("drop").ondrop = (e) => {
  e.preventDefault();
  $("drop").classList.remove("drag");
  addFiles(e.dataTransfer.files);
};
$("mode").onchange = modeHint;
document.querySelectorAll("[data-preset]").forEach(
  (b) =>
    (b.onclick = () => {
      preset = b.dataset.preset;
      refresh();
    }),
);
$("cancel").onclick = () => {
  controller?.abort();
  $("cancel").disabled = true;
  $("progressText").textContent = "Membatalkan pada tahap berjalan…";
};
$("clear").onclick = () => {
  if (busy) return;
  queue = [];
  results = [];
  release();
  $("notices").replaceChildren();
  $("progressTrack").hidden = true;
  $("progressText").textContent = "";
  renderResults();
  refresh();
};
function download(blob, name) {
  const a = document.createElement("a");
  const u = URL.createObjectURL(blob);
  a.href = u;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 2000);
}
function baseName(name) {
  return (
    name
      .replace(/\.pdf$/i, "")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .slice(0, 140) || "dokumen"
  );
}
function addButton(parent, label, cb, primary = false) {
  const b = el(
    "button",
    "button " + (primary ? "primary" : "secondary"),
    label,
  );
  b.type = "button";
  b.onclick = cb;
  parent.append(b);
  return b;
}
function renderFolderDownloads() {
  const container = $("folderDownloads");
  container.replaceChildren();
  const folders = new Map();
  for (const r of results) {
    if (!r.folder) continue;
    if (!folders.has(r.folder)) folders.set(r.folder, []);
    folders.get(r.folder).push(r);
  }
  container.hidden = folders.size === 0;
  for (const [folder, items] of folders) {
    const row = el("div", "folder-download");
    const eligible = items.filter(downloadable);
    const total = Math.max(items.length, queue.filter(q => q.folder === folder).length);
    const info = el("div", "file-name");
    info.append(el("strong", "", folder), el("small", "", eligible.length + " PDF siap diunduh dari " + total + " file. Struktur subfolder dipertahankan."));
    const button = addButton(row, "Unduh folder ZIP", async () => {
      button.disabled = true;
      button.textContent = "Menyiapkan ZIP…";
      try {
        download(await createZip(folderEntries(items)), safeSegment(folder) + "_sanitized.zip");
      } catch (err) {
        notice("Gagal membuat ZIP: " + String(err?.message || err));
      } finally {
        button.disabled = busy || !eligible.length;
        button.textContent = "Unduh folder ZIP";
      }
    });
    button.setAttribute("aria-label", "Unduh folder " + folder + " sebagai ZIP");
    button.disabled = busy || !eligible.length;
    row.prepend(info);
    if (items.some(r => !downloadable(r)) || items.length < total) {
      info.append(el("small", "", "File yang gagal, diblokir, dibatalkan, atau belum selesai tidak disertakan."));
    }
    container.append(row);
  }
}
function renderResults() {
  release();
  renderFolderDownloads();
  const list = $("resultList");
  list.replaceChildren();
  $("totalDone").textContent = results.length;
  $("totalPass").textContent = results.filter(
    (r) => r.status === "pass",
  ).length;
  $("totalReview").textContent = results.filter(
    (r) => r.status !== "pass",
  ).length;
  if (!results.length) {
    let blank = el("div", "empty result-empty");
    const i = el("span");
    i.innerHTML = svg("file");
    blank.append(
      i,
      el("strong", "", "Hasil akan muncul di sini"),
      el("p", "", "Tambahkan dokumen dan jalankan sanitasi."),
    );
    list.append(blank);
    return;
  }
  for (const r of results) {
    const card = el("article", "result-card");
    const header = el("div", "result-header");
    const icon = el("div", "file-icon");
    icon.innerHTML = svg("file");
    const desc = el("div", "file-name");
    desc.append(el("strong", "", r.relativePath || r.name));
    const statusClass =
      r.status === "pass" ? "pass" : r.status === "review" ? "warn" : "fail";
    const statusText =
      {
        pass: "Terverifikasi lokal",
        review: "Perlu tinjauan",
        blocked: "Diblokir: teks",
        error: "Gagal",
        cancelled: "Dibatalkan",
      }[r.status] || r.status;
    if (r.blob)
      desc.append(
        el(
          "small",
          "",
          fmt(r.originalSize) +
            " → " +
            fmt(r.size) +
            " · " +
            r.total +
            " halaman",
        ),
      );
    header.append(icon, desc, el("span", "status " + statusClass, statusText));
    card.append(header);
    if (r.error) {
      card.append(el("p", "result-messages", r.error));
      list.append(card);
      continue;
    }
    if (r.notes?.length) {
      const notes = el("ul", "result-messages");
      for (const n of r.notes) notes.append(el("li", "", n));
      card.append(notes);
    }
    if (r.structure) card.append(el("p", "help", r.structure));
    const actions = el("div", "result-actions");
    if (r.status === "blocked") {
      const disabled = addButton(
        actions,
        "PDF diblokir oleh validasi",
        () => {},
      );
      disabled.disabled = true;
      card.append(
        el(
          "p",
          "help",
          "Coba mode OCR visual atau periksa sumber, lalu ulangi. Jika dokumen memang hanya gambar, pilih mode yang sesuai secara eksplisit.",
        ),
      );
    } else {
      addButton(
        actions,
        "Unduh PDF",
        () => download(r.blob, pdfName(r.name)),
        true,
      );
    }
    addButton(actions, "Laporan JSON", () => {
      const { blob, originalPreview, outputPreview, ...report } = r;
      download(
        new Blob([JSON.stringify(report, null, 2)], {
          type: "application/json",
        }),
        baseName(r.name) + "_validasi.json",
      );
    });
    card.append(actions);
    const detail = el("details", "result-detail");
    detail.append(
      el("summary", "", "Lihat validasi per halaman dan pratinjau"),
    );
    const table = el("table");
    const head = el("thead");
    const hr = el("tr");
    for (const h of [
      "Halaman",
      "Sumber teks",
      "DPI",
      "Karakter keluaran",
      "Hasil",
      "Catatan",
    ])
      hr.append(el("th", "", h));
    head.append(hr);
    table.append(head);
    const body = el("tbody");
    for (const p of r.records) {
      const tr = el("tr");
      for (const value of [
        p.page,
        p.source,
        p.dpi,
        p.extracted,
        p.status,
        [p.warning, p.skipped ? p.skipped + " karakter tidak didukung" : ""]
          .filter(Boolean)
          .join(" · ") || "—",
      ])
        tr.append(el("td", "", String(value)));
      body.append(tr);
    }
    table.append(body);
    const wrap = el("div", "table-wrap");
    wrap.append(table);
    detail.append(wrap);
    if (r.originalPreview && r.outputPreview) {
      const previews = el("div", "previews");
      for (const [label, blob] of [
        ["Sumber · halaman 1", r.originalPreview],
        ["Hasil · halaman 1", r.outputPreview],
      ]) {
        const box = el("div");
        const image = el("img");
        image.alt = label;
        image.src = url(blob);
        box.append(el("small", "", label), image);
        previews.append(box);
      }
      detail.append(
        previews,
        el(
          "p",
          "preview-caution",
          "Pratinjau kecil hanya untuk halaman pertama. Periksa seluruh PDF di penampil tepercaya sebelum upload.",
        ),
      );
    }
    card.append(detail);
    list.append(card);
  }
}
$("start").onclick = async () => {
  if (busy || !queue.length) return;
  if (!$("limit").checkValidity()) {
    $("limit").reportValidity();
    return;
  }
  const options = {
    mode: $("mode").value,
    preset,
    lang: $("lang").value,
    limit: Number($("limit").value) || 0,
    strict: $("strict").checked,
    allowSigned: $("signed").checked,
  };
  busy = true;
  controller = new AbortController();
  $("cancel").disabled = false;
  $("progressTrack").hidden = false;
  $("progressBar").style.width = "0%";
  results = [];
  renderResults();
  queue.forEach((x) => (x.state = "Menunggu"));
  refresh();
  try {
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (controller.signal.aborted) break;
      item.state = "Diproses";
      refresh();
      let current = 0;
      try {
        const result = await sanitizePdf(
          item.file,
          options,
          (percent, status) => {
            if (percent !== null) current = Math.max(current, percent);
            $("progressBar").style.width =
              Math.min(100, ((i + current / 100) / queue.length) * 100) + "%";
            $("progressText").textContent =
              "File " + (i + 1) + "/" + queue.length + " · " + status;
          },
          controller.signal,
        );
        results.push({ ...result, folder: item.folder, relativePath: item.relativePath });
        item.state =
          result.status === "pass"
            ? "Selesai"
            : result.status === "blocked"
              ? "Diblokir"
              : "Tinjau hasil";
      } catch (err) {
        const cancelled =
          controller.signal.aborted || err?.name === "AbortError";
        item.state = cancelled ? "Dibatalkan" : "Gagal";
        results.push({
          name: item.file.name,
          folder: item.folder,
          relativePath: item.relativePath,
          status: cancelled ? "cancelled" : "error",
          error: cancelled
            ? "Pemrosesan dibatalkan."
            : String(err?.message || err),
        });
      }
      renderResults();
      refresh();
    }
  } finally {
    const cancelled = controller.signal.aborted;
    busy = false;
    controller = null;
    $("cancel").disabled = false;
    $("progressText").textContent = cancelled
      ? "Proses dibatalkan. Hasil file yang sudah selesai tetap tersedia."
      : "Selesai · " + results.length + " file diperiksa.";
    if (!cancelled) $("progressBar").style.width = "100%";
    refresh();
    renderResults();
  }
};
refresh();
renderResults();
