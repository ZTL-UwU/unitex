#!/bin/sh
# Downloads the test documents at fixed commits and builds each once with the
# local XeLaTeX, for the .bbl and .ind files and for the comparison.
# The documents are untrusted: no latexmkrc and no shell escape.
#   sh fetch.sh            the documents
#   sh fetch.sh bibtex     BibTeX as WASM; needs rustup with the target wasm32-wasip1
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=${S2_WORK:-$here/.work}

checkout() { # folder, repository, commit
  mkdir -p "$1"
  git -C "$1" init -q
  git -C "$1" fetch -q --depth 1 "https://github.com/$2" "$3"
  git -C "$1" checkout -q FETCH_HEAD
}

if [ "${1:-}" = bibtex ]; then
  [ -e "$work/texyon" ] || checkout "$work/texyon" texyon-org/texyon e10c8d79b1fbe5431da90a1efe582ac4f6d7ccea
  mkdir "$work/bibtex" "$work/bibtex/crates"
  cp "$here/bibtex/main.rs" "$here/bibtex/Cargo.toml" "$here/bibtex/Cargo.lock" "$work/bibtex/"
  for crate in bridge_core engine_bibtex errors io_base status_base; do cp -R "$work/texyon/crates/$crate" "$work/bibtex/crates/"; done
  mv "$work/bibtex/crates/bridge_core/build.rs" "$work/bibtex/bridge_core-build.rs.unused"
  patch -d "$work/bibtex" -p1 < "$here/bibtex/texyon.patch"
  cargo build --release --locked --target wasm32-wasip1 --manifest-path "$work/bibtex/Cargo.toml"
  cp "$work/bibtex/target/wasm32-wasip1/release/bibtex-wasm.wasm" "$work/"
  exit
fi

document() { # name, repository, commit, main file without .tex
  docs=$work/docs/$1
  if [ -e "$docs" ]; then echo "$1 is already there"; return; fi
  checkout "$docs" "$2" "$3"
  prepare "$1" "$4"
}
prepare() { # name, main file without .tex
  docs=$work/docs/$1
  [ "$1" != hott ] || printf '\\newcommand{\\OPTversion}{s2}\n' > "$docs/version.tex"
  mkdir -p "$work/ref"
  cp -R "$docs" "$work/ref/$1"
  # Exits with an error for documents that have some, but still writes the files.
  (cd "$work/ref/$1" && timeout 600 nice latexmk -norc -xelatex -latexoption=-no-shell-escape -interaction=nonstopmode -file-line-error -f "$2.tex" > build.log 2>&1) || true
  cp "$work/ref/$1/$2.bbl" "$docs/"
  [ "$1" != hott ] || cp "$work/ref/$1/$2.ind" "$docs/"
  echo "$1: $(pdfinfo "$work/ref/$1/$2.pdf" | grep Pages)"
}

document howell thowell/thesis 5f76f744f26e5a5a86536fff598d6431a542086d main
document fpga KastnerRG/pp4fpgas 7260b0996e8df2766fa0b2cbc9be6703bbcdd1ec main
document hott HoTT/book 578b85cc8d586b1677ec4335148adeb443057d24 hott-online
if [ ! -e "$work/docs/fpga2" ]; then
  # The same book without pdfcomment, which stops Texyon from keeping checkpoints.
  cp -R "$work/docs/fpga" "$work/docs/fpga2"
  sed 's/^\\usepackage\[draft\]{pdfcomment}$/\\usepackage{hyperref}\\newcommand{\\pdfmargincomment}[2][]{}/' "$work/docs/fpga/main.tex" > "$work/docs/fpga2/main.tex"
  prepare fpga2 main
fi
