# ComfyUI-Filebrowser

A floating file-browser panel for ComfyUI that lets you manage files and folders inside the **input/** and **output/** directories without leaving the UI.

![Screenshot placeholder — replace with an actual capture](web/screenshot.png)

## Features

| Feature | Details |
|---------|---------|
| **Browse** | Navigate `input/` and `output/` trees with breadcrumb pathbar |
| **Upload** | Drag-free multi-file upload to the current directory |
| **New Folder** | Create directories in-place |
| **Rename** | Inline rename for files and folders |
| **Move** | Batch-move selected items to any directory (cross-root supported) |
| **Delete** | Single or batch delete with confirmation |
| **Select** | Checkbox selection with Select All / Deselect All |
| **Draggable** | Window position is saved to `localStorage` between sessions |

## Requirements

| Dependency | Why |
|------------|-----|
| **ComfyUI** ≥ 0.9 | Uses `PromptServer` for route registration |
| **[ComfyUI-MCE](../ComfyUI-MCE)** | Provides the bottom-bar pill ("Files") that toggles the panel |

## Installation

1. Clone this repo into `ComfyUI/custom_nodes/`:

   ```bash
   cd ComfyUI/custom_nodes
   git clone https://github.com/noesclavo/ComfyUI-Filebrowser.git
   ```

2. Make sure **ComfyUI-MCE** is also installed in `custom_nodes/`.

3. Restart ComfyUI. A **Files** pill appears in the MCE bottom bar.

## API Endpoints

All endpoints are registered under `/filebrowser/` on the ComfyUI server.

| Method | Path | Body / Query | Description |
|--------|------|-------------|-------------|
| `GET` | `/filebrowser/roots` | — | Returns available root directories (`input`, `output`) |
| `POST` | `/filebrowser/list` | `{ root, path }` | List directory contents |
| `POST` | `/filebrowser/mkdir` | `{ root, parent, name }` | Create a new folder |
| `POST` | `/filebrowser/rename` | `{ root, path, new_name }` | Rename a file or folder |
| `POST` | `/filebrowser/move` | `{ src_root, src_path, dst_root, dst_dir }` | Move item to another directory |
| `POST` | `/filebrowser/delete` | `{ root, path }` | Delete a file or folder |
| `POST` | `/filebrowser/upload?root=&path=` | `multipart/form-data` | Upload files to a directory |

## Security

- **Path traversal protection** — `..` segments and path escapes are blocked.
- **Symlink safety** — Symlinks cannot be deleted (prevents escaping the allowed roots).
- **Scoped roots** — All operations are sandboxed to `ComfyUI/input/` and `ComfyUI/output/`.

## License

MIT
