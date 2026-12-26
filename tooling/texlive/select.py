"""Read the release as data. Never extract links, modes or arbitrary paths."""

import json
from pathlib import Path
import re
import sys
import tarfile

release = "texlive-20260301"
prefix = release + "-texmf/texmf-dist/"
runtime = re.compile(
    r"tex/(generic|latex|lualatex|luatex|plain)/|"
    r"tex/context/base/mkii/supp-pdf.mkii$|"
    r"fonts/(afm|cid|enc|map|opentype|tfm|truetype|type1|vf)/|"
    r"bibtex/(bib|bst|csf)/|makeindex/|metapost/|"
    # Lua modules of packages, which LuaTeX looks for here too.
    r"scripts/.+\.lua$|web2c/texmf.cnf$"
)
excluded = (".exe", ".pl", ".sh", ".cmd", ".py", ".bat", ".js", ".swf", ".tgz")
with tarfile.open(release + "-extra.tar.xz") as archive:
    entry = archive.getmember(release + "-extra/tlpkg/texlive.tlpdb")
    if not entry.isfile():
        raise ValueError(entry.name)
    database = archive.extractfile(entry).read().decode()

owners = {}
licences = {}
for record in database.split("\n\n"):
    name = record.split("\n")[0].removeprefix("name ")
    licence = re.search(r"^catalogue-license (.*)$", record, re.M)
    if licence and re.search(r"unknown|nonfree|noinfo|nosell", licence[1]):
        continue
    # No package that is only under a licence for network use.
    if licence and set(licence[1].split()) <= {"agpl3", "eupl"}:
        continue
    # Some distribution files, including the generated maps and language
    # tables, have no separate CTAN record.
    if not licence and not (name.startswith("hyphen-") or name in (
        "00texlive.image", "latexconfig", "texlive-scripts", "texlive.infra"
    )):
        continue
    for path in re.findall(r"^ texmf-dist/(.+)$", record, re.M):
        if runtime.match(path) and not path.lower().endswith(excluded):
            owners[path] = name
            licences[name] = licence[1] if licence else "TeX Live distribution"

root = Path("tree")
root.mkdir()
files = {}
with tarfile.open(fileobj=sys.stdin.buffer, mode="r|", stream=True) as archive:
    for entry in archive:
        if not entry.name.startswith(prefix) or not entry.isfile():
            continue
        path = entry.name[len(prefix):]
        if path not in owners:
            continue
        if ".." in path.split("/") or "\\" in path or path.startswith("/"):
            raise ValueError(path)
        target = root / path
        target.parent.mkdir(exist_ok=True, parents=True)
        with target.open("xb") as out:
            out.write(archive.extractfile(entry).read())
        files[path] = owners[path]
Path("files.json").write_text(json.dumps(files, sort_keys=True))
Path("licences.json").write_text(json.dumps({name: licences[name] for name in set(files.values())}, sort_keys=True))
print(len(files), "files from", len(set(files.values())), "packages")
