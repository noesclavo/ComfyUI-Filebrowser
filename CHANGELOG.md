# Changelog

All notable changes to ComfyUI-Filebrowser are documented here.

## [Unreleased]

### Added
- **Shift+click range selection** — hold Shift and click a checkbox or row to select all items between the last click and the current one
- **Row-click toggle** — click anywhere on a file row (not just the checkbox) to toggle selection
- **File name-click toggle** — clicking a file's name toggles selection (directory names still navigate into the folder)

### Current State (initial snapshot)

- **Server**: 7 API endpoints — roots, list, mkdir, rename, move, delete, upload
- **Frontend**: Floating draggable panel with breadcrumb pathbar, checkbox selection, batch move/delete, file upload
- **Security**: Path-traversal blocking, symlink refusal, scoped to `input/` and `output/` only
- **Integration**: MCE bottom-bar pill ("Files") via `ComfyUI-MCE` dependency
- **Persistence**: Panel position saved in `localStorage`
