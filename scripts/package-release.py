from __future__ import annotations

import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RELEASE_DIR = ROOT / "release"
ARCHIVE_PREFIX = "holmesgpt-web-ui"
EXCLUDED_PARTS = {".git", ".venv", "node_modules", "__pycache__", "release"}
EXCLUDED_NAMES = {".env", "access-token", "oauth-token", "api-key.json", "history.db"}


def release_version() -> str:
    try:
        result = subprocess.run(
            ["git", "describe", "--tags", "--always"],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
        version = result.stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        version = "dev"
    return "".join(character if character.isalnum() or character in ".-_" else "-" for character in version)


def include_member(member: tarfile.TarInfo) -> tarfile.TarInfo | None:
    path = Path(member.name)
    if any(part in EXCLUDED_PARTS for part in path.parts):
        return None
    if path.name.startswith(".env") or path.name in EXCLUDED_NAMES:
        return None
    if path.suffix in {".pem", ".key", ".db", ".pyc"}:
        return None
    if member.name == "scripts/start.sh":
        member.mode |= 0o111
    return member


def main() -> None:
    frontend_index = ROOT / "frontend" / "dist" / "index.html"
    if not frontend_index.is_file():
        raise SystemExit("Frontend build missing. Run `npm --prefix frontend run build` first.")

    RELEASE_DIR.mkdir(parents=True, exist_ok=True)
    archive_path = RELEASE_DIR / f"{ARCHIVE_PREFIX}-{release_version()}.tar.gz"
    with tarfile.open(archive_path, "w:gz") as archive:
        for name in ("README.md", "LICENSE", "Makefile", ".gitignore", ".gitattributes", "backend", "frontend", "scripts"):
            source = ROOT / name
            if source.exists():
                archive.add(source, arcname=name, recursive=True, filter=include_member)
    print(f"Production release created: {archive_path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
