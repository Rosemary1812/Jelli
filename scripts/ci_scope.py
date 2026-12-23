"""Select checks from the exact merge tree that Actions checked out."""
import os
from pathlib import PurePosixPath
import subprocess


def frontend(path):
    if path.parent == PurePosixPath("app"):
        return path.suffix in (".ts", ".tsx") and path.name not in (
            "VerifyLive.test.tsx", "verify-navigation.ts",
        )
    if path.parent == PurePosixPath("examples/preview"):
        return path.name in ("bridge.tsx", "fixture.tsx", "build.mjs", "preview.test.mjs")
    return path.parts[:2] == ("app", "assets") and path.suffix == ".svg"


def scope(base, head):
    # Only a PR merge with the two expected parents is safe to narrow.
    if not base or not head:
        return "full"
    try:
        parents = subprocess.check_output(["git", "show", "-s", "--format=%P", "HEAD"])
        if parents.decode().split() != [base, head]:
            return "full"
        # Keep both sides of renames, even across scopes. Don't split filenames on whitespace.
        diff = subprocess.check_output([
            "git", "diff", "--raw", "-z", "--no-renames", base, "HEAD", "--",
        ]).split(b"\0")
    except subprocess.CalledProcessError:
        return "full"

    mode = "docs"
    if len(diff) < 3:
        return "full"
    for meta, name in zip(diff[::2], diff[1::2]):
        path = PurePosixPath(os.fsdecode(name))
        _, mode_after, _, _, status = meta.split()
        if str(path) in ("README.md", "README.zh-CN.md", "app/AGENT-MARKS.md", "examples/preview/README.md") or (
            path.parts[0] == "docs" and path.suffix in (".md", ".png", ".gif", ".svg")
        ):
            continue
        if not frontend(path) or mode_after != b"100644" or status not in (b"A", b"M"):
            return "full"
        mode = "frontend"
    return mode


if __name__ == "__main__":
    print(scope(os.getenv("PR_BASE"), os.getenv("PR_HEAD")))
