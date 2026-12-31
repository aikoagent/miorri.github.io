"""Package the static trainer for direct local-file testing. Uses only stdlib."""

import argparse
import pathlib
import re
import subprocess
import zipfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=pathlib.Path, help="Destination ZIP file")
    args = parser.parse_args()
    source = pathlib.Path(__file__).resolve().parents[1]
    html = (source / "index.html").read_text(encoding="utf-8")
    css = (source / "trainer.css").read_text(encoding="utf-8")
    core = (source / "core.js").read_text(encoding="utf-8")
    app = (source / "app.js").read_text(encoding="utf-8")
    core = re.sub(r"^export ", "", core, flags=re.MULTILINE)
    app, count = re.subn(
        r"^import\s*\{[\s\S]*?\}\s*from './core\.js';\s*", "", app, count=1
    )
    if count != 1 or re.search(r"^\s*(import|export)\s", core + "\n" + app, re.MULTILINE):
        raise ValueError("Unexpected module structure; refusing to produce a broken preview")
    script = '(function () {\n"use strict";\n' + core + "\n" + app + "\n})();\n"
    css = re.sub(r"^@charset[^\n]*\n", "", css)
    if "</script" in script.lower() or "</style" in css.lower():
        raise ValueError("Inline closing tag needs escaping before packaging")
    html, count = re.subn(
        r'  <link rel="stylesheet" href="trainer.css">',
        lambda _: "<style>\n" + css + "\n</style>", html, count=1
    )
    if count != 1:
        raise ValueError("Expected one stylesheet link")
    html, count = re.subn(r'  <script type="module" src="app.js"></script>\n', "", html, count=1)
    if count != 1 or html.count("</body>") != 1:
        raise ValueError("Expected one module script and body")
    html = html.replace('class="home-link" href="../"', 'class="home-link" href="https://miorri.github.io/"', 1)
    html = html.replace("</body>", "<script>\n" + script + "</script>\n</body>", 1)
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=source, text=True).strip()
    dirty = subprocess.check_output(["git", "status", "--porcelain", "--", "."], cwd=source, text=True).strip()
    version = commit + (" + local changes" if dirty else "")
    readme = f"""INATURALIST ID TRAINER — LOCAL PREVIEW

1. Extract this ZIP fully.
2. Open index.html in your browser.
3. Search for at least two creatures, select them, then start practising.

No server, installation, npm, or iNaturalist login is required.
Internet access is required for searches and photos.

Click a photo to enlarge it. Close the viewer to answer. Click the enlarged
photo to zoom in or out. When zoomed in, click and drag to move around.
Search results stay visible after selection, so you can select several matches.
After skipping, make a guess before you can skip again.
Use Reset all scores below High scores to clear saved scores and session stats.

Source: https://github.com/aikoagent/miorri.github.io/tree/preview/inaturalist-trainer
Source version: {version}

Preview high scores are separate from the published site's scores. Browsers
that block storage for local files use the page's temporary memory fallback.

The source folder contains the four original runtime files, unchanged.
To serve those module files instead, run this optional command inside source:
    python -m http.server 8765 --bind 127.0.0.1
Then open http://localhost:8765/.
"""
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(args.output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        archive.writestr("inaturalist-trainer/index.html", html)
        archive.writestr("inaturalist-trainer/READ-ME.txt", readme)
        for name in ("index.html", "trainer.css", "core.js", "app.js"):
            archive.writestr("inaturalist-trainer/source/" + name, (source / name).read_bytes())
    with zipfile.ZipFile(args.output) as archive:
        if archive.testzip() is not None:
            raise ValueError("ZIP integrity check failed")
        for name in ("index.html", "trainer.css", "core.js", "app.js"):
            if archive.read("inaturalist-trainer/source/" + name) != (source / name).read_bytes():
                raise ValueError("ZIP source differs from the working files")
    print(f"Created {args.output} ({args.output.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
