import { app } from "../../scripts/app.js";
import { registerMcePill } from "/extensions/ComfyUI-MCE/mce_bottom_bar.js";

const EXT_NAME = "ComfyUI-Filebrowser.Panel";
const POS_KEY = "cui_filebrowser_panel_pos_v1";

function el(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k === "style") n.style.cssText = v;
    else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of children) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  return n;
}

function joinPath(a, b) {
  a = (a || "").replace(/\/+$/g, "");
  b = (b || "").replace(/^\/+/g, "");
  if (!a) return b;
  if (!b) return a;
  return `${a}/${b}`;
}

function dirname(p) {
  p = (p || "").replace(/\/+$/g, "");
  const idx = p.lastIndexOf("/");
  if (idx === -1) return "";
  return p.slice(0, idx);
}

function makeKey(root, path) {
  return `${root}::${path}`;
}

async function api(path, body = null) {
  const opts = body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { method: "GET" };

  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.ok === false) {
    const msg = data?.error || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

function loadCssOnce(url) {
  const bust = `v=${Date.now()}`;
  const href = url.includes("?") ? `${url}&${bust}` : `${url}?${bust}`;

  const existing = [...document.querySelectorAll("link")].find(l => (l.href || "").includes(url));
  if (existing) return;

  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function loadPanelPos() {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (typeof obj?.left !== "number" || typeof obj?.top !== "number") return null;
    return obj;
  } catch {
    return null;
  }
}

function savePanelPos(left, top) {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify({ left, top }));
  } catch { }
}

app.registerExtension({
  name: EXT_NAME,

  async setup() {
    loadCssOnce("/extensions/ComfyUI-Filebrowser/filebrowser_panel.css");

    // Panel
    const panel = el("div", { id: "cui_filebrowser_panel" }, []);

    const header = el("div", { id: "cui_filebrowser_header" }, [
      el("div", { id: "cui_filebrowser_title" }, ["ComfyUI Filebrowser"]),
      el("div", { id: "cui_filebrowser_controls" }, [
        el("button", { class: "cui_fb_btn" }, ["input"]),
        el("button", { class: "cui_fb_btn" }, ["output"]),
        el("button", { class: "cui_fb_btn" }, ["Refresh"]),
      ]),
    ]);
    const [btnRootInput, btnRootOutput, btnRefresh] = header.querySelectorAll("button");

    const body = el("div", { id: "cui_filebrowser_body" }, []);
    const pathbar = el("div", { id: "cui_filebrowser_pathbar" }, []);
    const list = el("div", { id: "cui_filebrowser_list" }, []);

    const footerStatus = el("div", { id: "cui_filebrowser_status" }, ["Ready"]);

    const btnSelectAll = el("button", { class: "cui_fb_btn", id: "cui_fb_select_all" }, ["Select All"]);
    const btnSelectNone = el("button", { class: "cui_fb_btn", id: "cui_fb_select_none" }, ["Deselect All"]);

    const btnUpload = el("button", { class: "cui_fb_btn", id: "cui_fb_upload" }, ["Upload"]);
    const fileInput = el("input", { type: "file", multiple: "multiple", style: "display:none" });
    document.body.appendChild(fileInput);

    const btnNewFolder = el("button", { class: "cui_fb_btn", id: "cui_fb_newfolder" }, ["New Folder"]);
    const btnBatchMove = el("button", { class: "cui_fb_btn", id: "cui_fb_batch_move" }, ["Move Selected…"]);
    const btnBatchDelete = el("button", { class: "cui_fb_btn", id: "cui_fb_batch_delete" }, ["Delete Selected"]);

    const footer = el("div", { id: "cui_filebrowser_footer" }, [
      el("div", { id: "cui_filebrowser_footer_left" }, [footerStatus]),
      el("div", { id: "cui_filebrowser_footer_right" }, [
        btnSelectAll,
        btnSelectNone,
        btnUpload,
        btnNewFolder,
        btnBatchMove,
        btnBatchDelete,
      ]),
    ]);

    body.appendChild(pathbar);
    body.appendChild(list);

    panel.appendChild(header);
    panel.appendChild(body);
    panel.appendChild(footer);
    document.body.appendChild(panel);

    // Preview modal for videos/images
    const previewOverlay = el("div", { id: "cui_fb_preview_overlay" });
    const previewContent = el("div", { id: "cui_fb_preview_content" });
    const previewClose = el("button", { id: "cui_fb_preview_close" }, ["✕"]);
    const previewTitle = el("div", { id: "cui_fb_preview_title" });
    previewOverlay.appendChild(previewContent);
    previewContent.appendChild(previewClose);
    previewContent.appendChild(previewTitle);
    document.body.appendChild(previewOverlay);

    previewOverlay.addEventListener("click", (ev) => {
      if (ev.target === previewOverlay) closePreview();
    });
    previewClose.addEventListener("click", () => closePreview());
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && previewOverlay.classList.contains("open")) closePreview();
    });

    function openPreview(root, filePath, fileName) {
      const serveUrl = `/filebrowser/serve?root=${encodeURIComponent(root)}&path=${encodeURIComponent(filePath)}`;
      const ext = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();

      // Remove old media
      const oldMedia = previewContent.querySelector("video, img");
      if (oldMedia) oldMedia.remove();

      previewTitle.textContent = fileName;

      if ([".mp4", ".webm", ".mov", ".avi"].includes(ext)) {
        const video = el("video", { controls: "true", autoplay: "true", class: "cui_fb_preview_media" });
        video.src = serveUrl;
        previewContent.appendChild(video);
      } else {
        const img = el("img", { class: "cui_fb_preview_media", src: serveUrl, alt: fileName });
        previewContent.appendChild(img);
      }

      previewOverlay.classList.add("open");
    }

    function closePreview() {
      previewOverlay.classList.remove("open");
      const media = previewContent.querySelector("video, img");
      if (media) {
        if (media.tagName === "VIDEO") media.pause();
        media.remove();
      }
    }

    // ─── Move modal DOM ───
    const moveOverlay = el("div", { id: "cui_fb_move_overlay" });
    const moveContent = el("div", { id: "cui_fb_move_content" });
    const moveTitle = el("div", { id: "cui_fb_move_title" }, ["Move to…"]);
    const moveRootInput = el("button", { class: "cui_fb_btn" }, ["input"]);
    const moveRootOutput = el("button", { class: "cui_fb_btn" }, ["output"]);
    const moveHeader = el("div", { id: "cui_fb_move_header" }, [
      moveTitle,
      el("div", { id: "cui_fb_move_roots" }, [moveRootInput, moveRootOutput]),
    ]);
    const movePathbar = el("div", { id: "cui_fb_move_pathbar" });
    const moveList = el("div", { id: "cui_fb_move_list" });
    const moveDest = el("div", { id: "cui_fb_move_dest" });
    const moveBtnHere = el("button", { class: "cui_fb_move_primary" }, ["Move Here"]);
    const moveBtnCancel = el("button", { class: "cui_fb_btn" }, ["Cancel"]);
    const moveFooter = el("div", { id: "cui_fb_move_footer" }, [
      moveDest,
      el("div", { id: "cui_fb_move_actions" }, [moveBtnCancel, moveBtnHere]),
    ]);
    moveContent.appendChild(moveHeader);
    moveContent.appendChild(movePathbar);
    moveContent.appendChild(moveList);
    moveContent.appendChild(moveFooter);
    moveOverlay.appendChild(moveContent);
    document.body.appendChild(moveOverlay);

    // Move modal state
    let moveRoot = "input";
    let movePath = "";
    let movePendingPaths = []; // source paths to move
    let moveSrcRoot = "input";

    function closeMoveModal() {
      moveOverlay.classList.remove("open");
      movePendingPaths = [];
    }

    moveOverlay.addEventListener("click", (ev) => {
      if (ev.target === moveOverlay) closeMoveModal();
    });
    moveBtnCancel.addEventListener("click", () => closeMoveModal());
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && moveOverlay.classList.contains("open")) closeMoveModal();
    });

    moveRootInput.addEventListener("click", () => {
      moveRoot = "input";
      movePath = "";
      refreshMoveModal();
    });
    moveRootOutput.addEventListener("click", () => {
      moveRoot = "output";
      movePath = "";
      refreshMoveModal();
    });

    async function refreshMoveModal() {
      // Render pathbar
      movePathbar.innerHTML = "";
      const rootChip = el("div", { class: "cui_fb_chip" }, [`${moveRoot}/`]);
      rootChip.addEventListener("click", () => { movePath = ""; refreshMoveModal(); });
      movePathbar.appendChild(rootChip);

      const parts = (movePath || "").split("/").filter(Boolean);
      let accum = "";
      for (const part of parts) {
        accum = joinPath(accum, part);
        const chip = el("div", { class: "cui_fb_chip", title: accum }, [part]);
        const chipPath = accum;
        chip.addEventListener("click", () => { movePath = chipPath; refreshMoveModal(); });
        movePathbar.appendChild(chip);
      }

      // Update destination label
      moveDest.textContent = `→ ${moveRoot}/${movePath || ""}`;

      // Fetch listing
      moveList.innerHTML = "";
      try {
        const data = await api("/filebrowser/list", { root: moveRoot, path: movePath });
        const dirs = (data.items || []).filter(it => it.is_dir);

        // Up row
        if (movePath) {
          const up = el("div", { class: "cui_fb_move_row" }, [
            el("div", { class: "cui_fb_icon" }, ["⬆️"]),
            el("div", {}, [".."]),
          ]);
          up.addEventListener("click", () => { movePath = dirname(movePath); refreshMoveModal(); });
          moveList.appendChild(up);
        }

        for (const dir of dirs) {
          const row = el("div", { class: "cui_fb_move_row" }, [
            el("div", { class: "cui_fb_icon" }, ["📁"]),
            el("div", {}, [dir.name]),
          ]);
          row.addEventListener("click", () => {
            movePath = joinPath(movePath, dir.name);
            refreshMoveModal();
          });
          moveList.appendChild(row);
        }

        if (!dirs.length && !movePath) {
          moveList.appendChild(el("div", { class: "cui_fb_move_empty" }, ["No folders."]));
        }
      } catch (e) {
        moveList.appendChild(el("div", { class: "cui_fb_move_empty" }, [`Error: ${e.message}`]));
      }
    }

    moveBtnHere.addEventListener("click", async () => {
      if (!movePendingPaths.length) return;

      try {
        for (let i = 0; i < movePendingPaths.length; i++) {
          setStatus(`Moving ${i + 1}/${movePendingPaths.length}…`);
          await api("/filebrowser/move", {
            src_root: moveSrcRoot,
            src_path: movePendingPaths[i],
            dst_root: moveRoot,
            dst_dir: movePath,
          });
          state.selected.delete(makeKey(moveSrcRoot, movePendingPaths[i]));
        }
        closeMoveModal();
        refresh();
      } catch (e) {
        closeMoveModal();
        alert(`Move failed: ${e.message}`);
        refresh();
      }
    });

    function openMoveModal(srcRoot, paths) {
      moveSrcRoot = srcRoot;
      movePendingPaths = paths;
      moveRoot = srcRoot;
      movePath = state.path; // start at current directory
      moveTitle.textContent = `Move ${paths.length} item(s) to…`;
      moveOverlay.classList.add("open");
      refreshMoveModal();
    }

    // Force default closed on load
    panel.style.display = "none";

    // Restore position
    const saved = loadPanelPos();
    if (saved) {
      panel.style.left = `${saved.left}px`;
      panel.style.top = `${saved.top}px`;
      panel.style.right = "auto";
    }

    // State
    const state = {
      open: false,
      root: "input",
      path: "",
      items: [],
      selected: new Set(), // root::path
      lastClickedIndex: -1, // for shift-click range select
    };

    function toggleItem(key) {
      if (state.selected.has(key)) state.selected.delete(key);
      else state.selected.add(key);
    }

    function selectRange(fromIdx, toIdx) {
      const lo = Math.min(fromIdx, toIdx);
      const hi = Math.max(fromIdx, toIdx);
      for (let i = lo; i <= hi; i++) {
        const it = state.items[i];
        if (!it) continue;
        const k = makeKey(state.root, joinPath(state.path, it.name));
        state.selected.add(k);
      }
    }

    function setStatus(msg) {
      footerStatus.textContent = msg;
    }

    // Register pill (order 20)
    const pillApi = registerMcePill({
      id: "files",
      label: "Files",
      order: 20,
      getIsOpen: () => state.open,
      onToggle: (open) => setOpen(open),
    });

    function setOpen(v) {
      state.open = v;
      panel.style.display = v ? "flex" : "none";
      panel.classList.toggle("open", v);
      pillApi.setOpen(v);
    }

    // Upload Handler
    btnUpload.addEventListener("click", () => {
      fileInput.value = "";
      fileInput.click();
    });

    fileInput.addEventListener("change", async () => {
      const files = fileInput.files;
      if (!files.length) return;

      setStatus("Uploading...");

      const formData = new FormData();
      for (const f of files) formData.append("files", f);

      const query = new URLSearchParams({ root: state.root, path: state.path });

      try {
        const res = await fetch(`/filebrowser/upload?${query}`, { method: "POST", body: formData });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);

        setStatus(`Uploaded ${data.count} file(s).`);
        refresh();
      } catch (e) {
        alert(`Upload failed: ${e.message}`);
        setStatus(`Upload failed: ${e.message}`);
      }
    });

    // Draggable window (header drag)
    (() => {
      let dragging = false;
      let startX = 0, startY = 0;
      let startLeft = 0, startTop = 0;

      header.addEventListener("mousedown", (e) => {
        const t = e.target;
        if (t && (t.tagName === "BUTTON" || t.closest("button"))) return;

        dragging = true;
        const rect = panel.getBoundingClientRect();
        startLeft = rect.left;
        startTop = rect.top;
        startX = e.clientX;
        startY = e.clientY;

        panel.style.left = `${startLeft}px`;
        panel.style.top = `${startTop}px`;
        panel.style.right = "auto";
        document.body.style.userSelect = "none";
      });

      window.addEventListener("mousemove", (e) => {
        if (!dragging) return;

        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        const rect = panel.getBoundingClientRect();
        const w = rect.width;
        const h = rect.height;

        const maxLeft = window.innerWidth - w - 10;
        const maxTop = window.innerHeight - h - 10;

        const left = clamp(startLeft + dx, 10, Math.max(10, maxLeft));
        const top = clamp(startTop + dy, 10, Math.max(10, maxTop));

        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
      });

      window.addEventListener("mouseup", () => {
        if (!dragging) return;
        dragging = false;
        document.body.style.userSelect = "";
        const rect = panel.getBoundingClientRect();
        savePanelPos(rect.left, rect.top);
      });
    })();

    function renderPathbar() {
      pathbar.innerHTML = "";

      const rootChip = el("div", { class: "cui_fb_chip" }, [`${state.root}/`]);
      rootChip.addEventListener("click", () => {
        state.path = "";
        refresh();
      });
      pathbar.appendChild(rootChip);

      const parts = (state.path || "").split("/").filter(Boolean);
      let accum = "";
      for (const part of parts) {
        accum = joinPath(accum, part);
        const chip = el("div", { class: "cui_fb_chip", title: accum }, [part]);
        chip.addEventListener("click", () => {
          state.path = accum;
          refresh();
        });
        pathbar.appendChild(chip);
      }


    }

    function updateStatus() {
      const c = state.selected.size;
      setStatus(`${state.root}/${state.path || ""} — ${c} selected`);
    }

    function renderList() {
      list.innerHTML = "";

      if (state.path) {
        const up = el("div", { class: "cui_fb_row" }, [
          el("div", { class: "cui_fb_check" }, [el("input", { type: "checkbox", disabled: "true" })]),
          el("div", { class: "cui_fb_name" }, [
            el("div", { class: "cui_fb_icon" }, ["⬆️"]),
            el("div", { class: "cui_fb_text" }, [".."]),
          ]),
          el("div", { class: "cui_fb_actions" }, []),
        ]);
        up.querySelector(".cui_fb_name").addEventListener("click", () => {
          state.path = dirname(state.path);
          refresh();
        });
        list.appendChild(up);
      }

      const THUMB_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tiff", ".tif"]);
      const VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".avi"]);
      const MEDIA_EXTS = new Set([...THUMB_EXTS, ...VIDEO_EXTS]);

      for (let idx = 0; idx < state.items.length; idx++) {
        const it = state.items[idx];
        const itemPath = joinPath(state.path, it.name);
        const key = makeKey(state.root, itemPath);
        const isSelected = state.selected.has(key);

        const ext = (it.name.lastIndexOf(".") !== -1) ? it.name.slice(it.name.lastIndexOf(".")).toLowerCase() : "";
        const isMedia = !it.is_dir && MEDIA_EXTS.has(ext);

        // Both image and video files get thumbnails (server handles ffmpeg for video)
        let iconEl;
        if (isMedia) {
          const thumbUrl = `/filebrowser/thumbnail?root=${encodeURIComponent(state.root)}&path=${encodeURIComponent(itemPath)}&size=48`;
          iconEl = el("img", { class: "cui_fb_thumb", src: thumbUrl, loading: "lazy", alt: "" });
        } else {
          iconEl = el("div", { class: "cui_fb_icon" }, [it.is_dir ? "📁" : "📄"]);
        }

        const row = el("div", { class: `cui_fb_row${isSelected ? " selected" : ""}` }, [
          el("div", { class: "cui_fb_check" }, [el("input", { type: "checkbox" })]),
          el("div", { class: "cui_fb_name" }, [
            iconEl,
            el("div", { class: "cui_fb_text", title: it.name }, [it.name]),
          ]),
          el("div", { class: "cui_fb_actions" }, [
            el("button", { class: "cui_fb_smallbtn" }, ["Rename"]),
            el("button", { class: "cui_fb_smallbtn" }, ["Delete"]),
          ]),
        ]);

        // Make file rows draggable for drop-into-workflow
        if (!it.is_dir) {
          row.draggable = true;
          row.addEventListener("dragstart", (ev) => {
            const relPath = `${state.root}/${itemPath}`;
            ev.dataTransfer.setData("text/plain", relPath);
            ev.dataTransfer.setData("application/comfyui-filebrowser", JSON.stringify({
              root: state.root,
              path: itemPath,
              name: it.name,
            }));
            ev.dataTransfer.effectAllowed = "copy";
          });
        }

        const cb = row.querySelector('input[type="checkbox"]');
        cb.checked = isSelected;

        // Checkbox: shift+click = range select, normal click = toggle
        cb.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (ev.shiftKey && state.lastClickedIndex >= 0) {
            selectRange(state.lastClickedIndex, idx);
            state.lastClickedIndex = idx;
            renderList();
            return;
          }
          toggleItem(key);
          row.classList.toggle("selected", state.selected.has(key));
          cb.checked = state.selected.has(key);
          state.lastClickedIndex = idx;
          updateStatus();
        });

        // Row click: no selection toggle (checkboxes only)

        // Single-click name: dirs navigate, files do nothing (drag initiates on mousedown)
        row.querySelector(".cui_fb_name").addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (it.is_dir) {
            state.path = joinPath(state.path, it.name);
            refresh();
          }
        });

        // Double-click name: media files open preview
        row.querySelector(".cui_fb_name").addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          if (!it.is_dir && isMedia) {
            openPreview(state.root, itemPath, it.name);
          }
        });

        const [btnRename, btnDelete] = row.querySelectorAll(".cui_fb_smallbtn");

        btnRename.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          const newName = prompt(`Rename "${it.name}" to:`, it.name);
          if (!newName || newName === it.name) return;

          try {
            setStatus("Renaming…");
            await api("/filebrowser/rename", { root: state.root, path: itemPath, new_name: newName.trim() });

            if (state.selected.has(key)) {
              state.selected.delete(key);
              state.selected.add(makeKey(state.root, joinPath(state.path, newName.trim())));
            }
            refresh();
          } catch (e) {
            alert(`Rename failed: ${e.message}`);
            refresh();
          }
        });

        btnDelete.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          const ok = confirm(`Delete "${state.root}/${itemPath}" ? This cannot be undone.`);
          if (!ok) return;

          try {
            setStatus("Deleting…");
            await api("/filebrowser/delete", { root: state.root, path: itemPath });
            state.selected.delete(key);
            refresh();
          } catch (e) {
            alert(`Delete failed: ${e.message}`);
            refresh();
          }
        });

        list.appendChild(row);
      }

      if (!state.items.length) {
        list.appendChild(el("div", { style: "padding:10px; opacity:0.7; color:#fff; font:12px sans-serif;" }, ["No items."]));
      }

      updateStatus();
    }

    async function refresh() {
      try {
        renderPathbar();
        setStatus("Loading…");
        const data = await api("/filebrowser/list", { root: state.root, path: state.path });
        state.items = data.items || [];
        renderPathbar();
        renderList();
      } catch (e) {
        setStatus(`Error: ${e.message}`);
      }
    }

    btnRootInput.addEventListener("click", () => {
      state.root = "input";
      state.path = "";
      refresh();
    });

    btnRootOutput.addEventListener("click", () => {
      state.root = "output";
      state.path = "";
      refresh();
    });

    btnRefresh.addEventListener("click", () => refresh());

    btnSelectAll.addEventListener("click", () => {
      for (const it of state.items) state.selected.add(makeKey(state.root, joinPath(state.path, it.name)));
      renderList();
    });

    btnSelectNone.addEventListener("click", () => {
      for (const it of state.items) state.selected.delete(makeKey(state.root, joinPath(state.path, it.name)));
      renderList();
    });

    btnNewFolder.addEventListener("click", async () => {
      const name = prompt("New folder name:", "New Folder");
      if (!name) return;
      try {
        setStatus("Creating folder…");
        await api("/filebrowser/mkdir", { root: state.root, parent: state.path, name: name.trim() });
        refresh();
      } catch (e) {
        alert(`Create folder failed: ${e.message}`);
        refresh();
      }
    });

    btnBatchDelete.addEventListener("click", async () => {
      const selected = [...state.selected].filter(k => k.startsWith(`${state.root}::`));
      if (!selected.length) return alert("No items selected.");

      const paths = selected.map(k => k.split("::")[1]);
      const ok = confirm(`Delete ${paths.length} item(s)? This cannot be undone.`);
      if (!ok) return;

      try {
        for (let i = 0; i < paths.length; i++) {
          setStatus(`Deleting ${i + 1}/${paths.length}…`);
          await api("/filebrowser/delete", { root: state.root, path: paths[i] });
          state.selected.delete(makeKey(state.root, paths[i]));
        }
        refresh();
      } catch (e) {
        alert(`Batch delete failed: ${e.message}`);
        refresh();
      }
    });

    btnBatchMove.addEventListener("click", () => {
      const selected = [...state.selected].filter(k => k.startsWith(`${state.root}::`));
      if (!selected.length) return alert("No items selected.");
      const paths = selected.map(k => k.split("::")[1]);
      openMoveModal(state.root, paths);
    });

    // ─── Canvas drop handler ───
    const FB_MIME_MAP = {
      ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
      ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
      ".tiff": "image/tiff", ".tif": "image/tiff",
      ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
      ".avi": "video/x-msvideo",
    };

    // Allow drop when dragging from filebrowser
    document.addEventListener("dragover", (ev) => {
      if (ev.dataTransfer.types.includes("application/comfyui-filebrowser")) {
        ev.preventDefault();
        ev.dataTransfer.dropEffect = "copy";
      }
    }, true);

    // Handle the drop — upload file then create a node
    document.addEventListener("drop", async (ev) => {
      const raw = ev.dataTransfer.getData("application/comfyui-filebrowser");
      if (!raw) return;

      ev.preventDefault();
      ev.stopPropagation();

      const { root, path, name } = JSON.parse(raw);
      const ext = (name.lastIndexOf(".") !== -1) ? name.slice(name.lastIndexOf(".")).toLowerCase() : "";
      const mime = FB_MIME_MAP[ext] || "application/octet-stream";
      const isImage = mime.startsWith("image/");
      const isVideo = mime.startsWith("video/");
      if (!isImage && !isVideo) return;

      console.log("[Filebrowser] Drop:", { root, path, name, mime });

      try {
        // 1. Fetch the raw file from our serve endpoint
        const serveUrl = `/filebrowser/serve?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`;
        const resp = await fetch(serveUrl);
        if (!resp.ok) throw new Error(`Serve failed: HTTP ${resp.status}`);
        const blob = await resp.blob();

        // 2. Upload to ComfyUI's input directory (root level, NO subfolder)
        const formData = new FormData();
        formData.append("image", new File([blob], name, { type: mime }));
        formData.append("overwrite", "true");
        // Do NOT set subfolder — file goes to root of input/

        const uploadResp = await fetch("/upload/image", { method: "POST", body: formData });
        if (!uploadResp.ok) throw new Error(`Upload failed: HTTP ${uploadResp.status}`);
        const uploadResult = await uploadResp.json();
        console.log("[Filebrowser] Uploaded:", uploadResult);

        // 3. Create the appropriate node
        let nodeTypeName = "LoadImage";
        if (isVideo) {
          const reg = LiteGraph.registered_node_types;
          if (reg["VHS_LoadVideo"]) nodeTypeName = "VHS_LoadVideo";
          else if (reg["LoadVideo"]) nodeTypeName = "LoadVideo";
        }

        const node = LiteGraph.createNode(nodeTypeName);
        if (!node) {
          console.error("[Filebrowser] Could not create node:", nodeTypeName);
          return;
        }

        // Position at mouse location on canvas
        const graphCanvas = app.canvas;
        if (graphCanvas && graphCanvas.graph_mouse) {
          node.pos = [graphCanvas.graph_mouse[0], graphCanvas.graph_mouse[1]];
        }

        app.graph.add(node);
        console.log("[Filebrowser] Node added:", nodeTypeName);

        // 4. Set widget value — the filename as returned by upload (no subfolder prefix)
        const val = uploadResult.name;
        const widgetNames = ["image", "video", "video_path", "filename"];

        let attempts = 0;
        const trySetWidget = () => {
          attempts++;
          const widget = node.widgets?.find(w => widgetNames.includes(w.name));
          if (widget) {
            // Inject into combo options if not present
            if (widget.options?.values && !widget.options.values.includes(val)) {
              widget.options.values.push(val);
            }
            widget.value = val;
            if (widget.callback) widget.callback(val);
            app.graph.setDirtyCanvas(true, true);
            console.log("[Filebrowser] Widget set:", widget.name, "=", val);
          } else if (attempts < 30) {
            setTimeout(trySetWidget, 100);
          } else {
            console.warn("[Filebrowser] Widget not found after 30 attempts");
          }
        };
        requestAnimationFrame(trySetWidget);

      } catch (err) {
        console.error("[Filebrowser] Drop to canvas failed:", err);
      }
    }, true);

    refresh();
  },
});

