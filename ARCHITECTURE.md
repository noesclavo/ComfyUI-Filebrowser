# Architecture

## Overview

ComfyUI-Filebrowser is a two-layer custom node: a **Python server** that exposes filesystem operations as HTTP endpoints, and a **JavaScript frontend** that renders a floating panel inside the ComfyUI UI.

```
┌──────────────────────────────────────────────┐
│  ComfyUI Browser (filebrowser_panel.js)      │
│  ┌─────────────┐  ┌──────────────────────┐   │
│  │  MCE Pill    │──│  Floating Panel      │   │
│  │  ("Files")   │  │  Header / Body /     │   │
│  └─────────────┘  │  Footer              │   │
│                    └──────────────────────┘   │
│              fetch("/filebrowser/…")          │
└───────────────────┬──────────────────────────┘
                    │ HTTP (JSON)
┌───────────────────▼──────────────────────────┐
│  ComfyUI Server (filebrowser_server.py)      │
│  ┌───────────────────────────────────────┐   │
│  │  aiohttp routes on PromptServer       │   │
│  │  ─ /roots  /list  /mkdir  /rename     │   │
│  │  ─ /move   /delete  /upload           │   │
│  └───────────────────────────────────────┘   │
│              os / shutil                     │
└───────────────────┬──────────────────────────┘
                    │
        ┌───────────▼───────────┐
        │  ComfyUI/input/       │
        │  ComfyUI/output/      │
        └───────────────────────┘
```

## File Map

| File | Role |
|------|------|
| `__init__.py` | Entry point — calls `setup_filebrowser_routes()`, exports empty node mappings, sets `WEB_DIRECTORY` |
| `filebrowser_server.py` | All server-side logic: path safety, directory listing, CRUD ops, upload handler |
| `web/filebrowser_panel.js` | UI: panel construction, state management, drag, selection, API calls |
| `web/filebrowser_panel.css` | Styles for the floating panel, rows, pathbar chips, buttons |

## Server Layer (`filebrowser_server.py`)

### Path Safety

`_safe_join(root_key, rel_path)` is the security gate for every endpoint:

1. Looks up the absolute base path from `ALLOWED_ROOTS` (`input` → `ComfyUI/input/`).
2. Strips leading slashes and rejects `..` path segments.
3. Joins and resolves via `os.path.abspath`.
4. Verifies the result shares `os.path.commonpath` with the base.

### Delete Safety

- Symlinks are refused (prevents following links outside the sandbox).
- `_rmtree_force` handles read-only files by `chmod`-ing before removal.

### Allowed Roots

Roots are derived at import time from the file's own location:

```
this file → custom_nodes/ComfyUI-Filebrowser/
         → custom_nodes/
         → ComfyUI/          ← COMFY_ROOT
```

Only `COMFY_ROOT/input` and `COMFY_ROOT/output` are exposed.

## Frontend Layer (`web/filebrowser_panel.js`)

### Dependency

Imports `registerMcePill` from `ComfyUI-MCE/mce_bottom_bar.js` to add a "Files" toggle pill in the MCE bottom bar.

### State Model

```js
state = {
  open: bool,         // panel visibility
  root: "input"|"output",
  path: string,       // relative path within root
  items: [],          // current directory listing
  selected: Set(),    // "root::path" keys
  moveMode: bool,     // when true, next "Move Selected…" click executes
}
```

### Rendering

- **Pathbar** — breadcrumb chips built from `state.path` segments; clickable.
- **List** — rows with checkbox, icon, name, rename/delete buttons.
- **Footer** — status text + batch action buttons.

### Dragging

Header is the drag handle. Position is clamped to the viewport and persisted in `localStorage` under `cui_filebrowser_panel_pos_v1`.
