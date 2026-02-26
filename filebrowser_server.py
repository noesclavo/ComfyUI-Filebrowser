import os
import io
import json
import shutil
import subprocess
from aiohttp import web
import stat
import mimetypes
from PIL import Image

THUMBNAIL_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tiff", ".tif"}
VIDEO_EXTENSIONS = {".mp4", ".webm", ".mov", ".avi"}

def _force_writable(path: str):
    try:
        os.chmod(path, stat.S_IRUSR | stat.S_IWUSR | stat.S_IXUSR)
    except Exception:
        pass

def _rmtree_force(path: str):
    # Make files/dirs writable as we walk, then retry the failing op
    def onerror(func, p, exc_info):
        _force_writable(p)
        try:
            func(p)
        except Exception:
            pass

    shutil.rmtree(path, onerror=onerror)


try:
    # ComfyUI uses PromptServer for route registration
    from server import PromptServer
except Exception:
    PromptServer = None


def _get_comfy_root():
    """
    Derive ComfyUI root from this file path:
    .../ComfyUI/custom_nodes/ComfyUI-Filebrowser/filebrowser_server.py
    -> .../ComfyUI
    """
    here = os.path.abspath(os.path.dirname(__file__))
    # up 2 levels: ComfyUI-Filebrowser -> custom_nodes -> ComfyUI
    return os.path.abspath(os.path.join(here, "..", ".."))


COMFY_ROOT = _get_comfy_root()
INPUT_ROOT = os.path.join(COMFY_ROOT, "input")
OUTPUT_ROOT = os.path.join(COMFY_ROOT, "output")

ALLOWED_ROOTS = {
    "input": INPUT_ROOT,
    "output": OUTPUT_ROOT,
}


def _json(data, status=200):
    return web.Response(
        text=json.dumps(data, ensure_ascii=False),
        status=status,
        content_type="application/json",
    )


def _safe_join(root_key: str, rel_path: str):
    """
    Make a safe absolute path within allowed root.
    rel_path is user-provided path relative to the root.
    """
    if root_key not in ALLOWED_ROOTS:
        raise ValueError("Invalid root")

    base = os.path.abspath(ALLOWED_ROOTS[root_key])

    # Normalize rel_path
    rel_path = rel_path or ""
    rel_path = rel_path.replace("\\", "/").lstrip("/")  # force relative-ish

    # Prevent obvious traversal early
    if ".." in rel_path.split("/"):
        raise ValueError("Path traversal blocked")

    candidate = os.path.abspath(os.path.join(base, rel_path))

    # Ensure candidate is still under base
    if os.path.commonpath([base, candidate]) != base:
        raise ValueError("Path escape blocked")

    return base, candidate


def _list_dir(abs_dir: str):
    items = []
    try:
        with os.scandir(abs_dir) as it:
            for entry in it:
                try:
                    stat = entry.stat(follow_symlinks=False)
                    items.append({
                        "name": entry.name,
                        "is_dir": entry.is_dir(follow_symlinks=False),
                        "size": stat.st_size if entry.is_file(follow_symlinks=False) else None,
                        "mtime": int(stat.st_mtime),
                    })
                except Exception:
                    # If stat fails for some file, still show it minimally
                    items.append({
                        "name": entry.name,
                        "is_dir": entry.is_dir(follow_symlinks=False),
                        "size": None,
                        "mtime": None,
                    })
    except FileNotFoundError:
        return []

    # Sort: dirs first, then files, alpha
    items.sort(key=lambda x: (0 if x["is_dir"] else 1, x["name"].lower()))
    return items


async def api_roots(request):
    return _json({
        "ok": True,
        "roots": [
            {"key": "input", "label": "input", "path": "input/"},
            {"key": "output", "label": "output", "path": "output/"},
        ],
    })


async def api_list(request):
    try:
        payload = await request.json()
        root = payload.get("root", "input")
        path = payload.get("path", "")
        base, abs_path = _safe_join(root, path)

        if not os.path.exists(abs_path):
            return _json({"ok": True, "exists": False, "items": [], "path": path, "root": root})

        if not os.path.isdir(abs_path):
            return _json({"ok": False, "error": "Not a directory"}, status=400)

        items = _list_dir(abs_path)
        return _json({
            "ok": True,
            "exists": True,
            "root": root,
            "path": path,
            "items": items,
        })
    except Exception as e:
        return _json({"ok": False, "error": str(e)}, status=400)


async def api_mkdir(request):
    try:
        payload = await request.json()
        root = payload.get("root", "input")
        parent = payload.get("parent", "")
        name = (payload.get("name") or "").strip()

        if not name:
            return _json({"ok": False, "error": "Folder name required"}, status=400)
        if "/" in name or "\\" in name:
            return _json({"ok": False, "error": "Invalid folder name"}, status=400)

        _, abs_parent = _safe_join(root, parent)
        abs_new = os.path.join(abs_parent, name)

        os.makedirs(abs_new, exist_ok=False)

        return _json({"ok": True})
    except FileExistsError:
        return _json({"ok": False, "error": "Folder already exists"}, status=400)
    except Exception as e:
        return _json({"ok": False, "error": str(e)}, status=400)


async def api_rename(request):
    """
    Rename within same parent folder. (Simple + safe)
    """
    try:
        payload = await request.json()
        root = payload.get("root", "input")
        path = payload.get("path", "")
        new_name = (payload.get("new_name") or "").strip()

        if not new_name:
            return _json({"ok": False, "error": "New name required"}, status=400)
        if "/" in new_name or "\\" in new_name:
            return _json({"ok": False, "error": "Invalid new name"}, status=400)

        base, abs_old = _safe_join(root, path)
        abs_parent = os.path.dirname(abs_old)
        abs_new = os.path.join(abs_parent, new_name)

        if not os.path.exists(abs_old):
            return _json({"ok": False, "error": "Source does not exist"}, status=404)

        if os.path.exists(abs_new):
            return _json({"ok": False, "error": "Destination already exists"}, status=400)

        os.rename(abs_old, abs_new)

        return _json({"ok": True})
    except Exception as e:
        return _json({"ok": False, "error": str(e)}, status=400)


async def api_move(request):
    """
    Move an item from src to dst (dst is a directory).
    Equivalent to: dst_dir / basename(src)
    Can move across input/output roots if you choose, but still within allowed roots.
    """
    try:
        payload = await request.json()

        src_root = payload.get("src_root", "input")
        src_path = payload.get("src_path", "")
        dst_root = payload.get("dst_root", "input")
        dst_dir = payload.get("dst_dir", "")

        _, abs_src = _safe_join(src_root, src_path)
        _, abs_dst_dir = _safe_join(dst_root, dst_dir)

        if not os.path.exists(abs_src):
            return _json({"ok": False, "error": "Source does not exist"}, status=404)
        if not os.path.isdir(abs_dst_dir):
            return _json({"ok": False, "error": "Destination is not a directory"}, status=400)

        dst_path = os.path.join(abs_dst_dir, os.path.basename(abs_src))
        if os.path.exists(dst_path):
            return _json({"ok": False, "error": "Destination already exists"}, status=400)

        shutil.move(abs_src, dst_path)
        return _json({"ok": True})
    except Exception as e:
        return _json({"ok": False, "error": str(e)}, status=400)

async def api_delete(request):
    try:
        payload = await request.json()
        root = payload.get("root", "input")
        path = payload.get("path", "")

        _, abs_path = _safe_join(root, path)

        if not os.path.exists(abs_path):
            return _json({"ok": False, "error": "Path does not exist"}, status=404)

        # Safety: never follow symlinks (prevents nuking something outside input/output)
        if os.path.islink(abs_path):
            return _json({"ok": False, "error": "Refusing to delete symlink"}, status=400)

        if os.path.isdir(abs_path):
            _rmtree_force(abs_path)
        else:
            _force_writable(abs_path)
            os.remove(abs_path)

        return _json({"ok": True})
    except Exception as e:
        return _json({"ok": False, "error": str(e)}, status=400)


async def api_upload(request):
    try:
        # We pass root/path as query params to avoid parsing order issues with multipart
        root = request.query.get("root", "input")
        path = request.query.get("path", "")

        base, abs_path = _safe_join(root, path)

        if not os.path.exists(abs_path):
            return _json({"ok": False, "error": "Destination path does not exist"}, status=404)
        if not os.path.isdir(abs_path):
            return _json({"ok": False, "error": "Destination is not a directory"}, status=400)

        reader = await request.multipart()

        count = 0
        while True:
            part = await reader.next()
            if part is None:
                break

            if part.filename:
                # Basic safety: force basename to prevent directory traversal
                filename = os.path.basename(part.filename)
                dst_file = os.path.join(abs_path, filename)

                # Write file (overwrite if exists)
                with open(dst_file, 'wb') as f:
                    while True:
                        chunk = await part.read_chunk()
                        if not chunk:
                            break
                        f.write(chunk)
                count += 1

        return _json({"ok": True, "count": count})

    except Exception as e:
        return _json({"ok": False, "error": str(e)}, status=500)


def _extract_video_frame(video_path: str) -> bytes | None:
    """Extract the first frame of a video as PNG bytes using ffmpeg."""
    try:
        result = subprocess.run(
            [
                "ffmpeg", "-i", video_path,
                "-vframes", "1",
                "-f", "image2pipe",
                "-vcodec", "png",
                "-loglevel", "error",
                "pipe:1",
            ],
            capture_output=True,
            timeout=10,
        )
        if result.returncode == 0 and result.stdout:
            return result.stdout
    except Exception:
        pass
    return None


async def api_thumbnail(request):
    """Serve a resized thumbnail for an image or video file."""
    try:
        root = request.query.get("root", "input")
        path = request.query.get("path", "")
        size = int(request.query.get("size", "48"))
        size = max(16, min(size, 256))  # clamp

        _, abs_path = _safe_join(root, path)

        if not os.path.isfile(abs_path):
            return web.Response(status=404)

        ext = os.path.splitext(abs_path)[1].lower()

        img = None

        if ext in THUMBNAIL_EXTENSIONS:
            img = Image.open(abs_path)
        elif ext in VIDEO_EXTENSIONS:
            frame_data = _extract_video_frame(abs_path)
            if frame_data:
                img = Image.open(io.BytesIO(frame_data))
            else:
                return web.Response(status=415)
        else:
            return web.Response(status=415)  # unsupported media type

        img.thumbnail((size, size), Image.LANCZOS)

        # Convert to RGB if necessary (e.g. RGBA PNGs, palette modes)
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")

        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=75)
        buf.seek(0)

        return web.Response(
            body=buf.read(),
            content_type="image/jpeg",
            headers={"Cache-Control": "public, max-age=300"},
        )
    except Exception:
        return web.Response(status=500)


SERVE_MIME_MAP = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".avi": "video/x-msvideo",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
}

async def api_serve(request):
    """Serve a raw file for preview (video playback, full-size image, etc.)."""
    try:
        root = request.query.get("root", "input")
        path = request.query.get("path", "")

        _, abs_path = _safe_join(root, path)

        if not os.path.isfile(abs_path):
            return web.Response(status=404)

        ext = os.path.splitext(abs_path)[1].lower()
        content_type = SERVE_MIME_MAP.get(ext) or mimetypes.guess_type(abs_path)[0] or "application/octet-stream"

        return web.FileResponse(
            abs_path,
            headers={
                "Content-Type": content_type,
                "Cache-Control": "public, max-age=60",
            },
        )
    except Exception:
        return web.Response(status=500)

def setup_filebrowser_routes():
    """
    Register endpoints under /mce/filebrowser/* (or any namespace you like).
    If PromptServer isn't available, do nothing.
    """
    if PromptServer is None:
        return

    routes = PromptServer.instance.routes

    # GET roots
    routes.get("/filebrowser/roots")(api_roots)

    # POST actions
    routes.post("/filebrowser/list")(api_list)
    routes.post("/filebrowser/mkdir")(api_mkdir)
    routes.post("/filebrowser/rename")(api_rename)
    routes.post("/filebrowser/move")(api_move)
    routes.post("/filebrowser/delete")(api_delete)

    # Upload route
    routes.post("/filebrowser/upload")(api_upload)

    # Thumbnail route
    routes.get("/filebrowser/thumbnail")(api_thumbnail)

    # Serve raw file (for video preview, full-size image, etc.)
    routes.get("/filebrowser/serve")(api_serve)

