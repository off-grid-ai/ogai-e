"""mkdocs hooks: wire the repo's markdown into the site without touching its words.

- A link to benchmarks/README.md goes to the rendered benchmarks page.
- A relative link to something the site does not serve (a folder, source code) goes to the file on GitHub.
- Images load lazily, so the benchmarks gallery opens fast.
"""

import posixpath
import re

REPO = "https://github.com/off-grid-ai/ogai-e/blob/main/"
LINK = re.compile(r"\]\(([^)\s]+)\)")
RENAMED = {"benchmarks/README.md": "benchmarks/results.md", "README.md": "index.md"}
SRC_OF = {v: k for k, v in RENAMED.items()}


def on_page_markdown(markdown, page, config, files):
    here = page.file.src_uri
    served = {f.src_uri for f in files}
    repo_here = SRC_OF.get(here, here)

    def fix(match):
        target = match.group(1)
        if re.match(r"^([a-z]+:|#|/)", target):
            return match.group(0)
        path, _, anchor = target.partition("#")
        repo_path = posixpath.normpath(posixpath.join(posixpath.dirname(repo_here), path))
        site_path = RENAMED.get(repo_path, repo_path)
        if site_path in served and not path.endswith("/"):
            rel = posixpath.relpath(site_path, posixpath.dirname(here) or ".")
        else:
            rel = REPO + repo_path + ("/" if path.endswith("/") else "")
        return "](" + rel + ("#" + anchor if anchor else "") + ")"

    return LINK.sub(fix, markdown)


def on_page_content(html, page, config, files):
    return re.sub(r"<img (?![^>]*\bloading=)", '<img loading="lazy" decoding="async" ', html)
