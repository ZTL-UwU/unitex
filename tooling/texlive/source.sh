#!/usr/bin/env bash
# Run in a private staging directory. Only the two signed release archives
# supply files. The public key may be refreshed without changing its identity.
set -euo pipefail
base=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026
key=C78B82D8C79512F79CC0D7C80D5E5D9106BAB6BC
export GNUPGHOME="$PWD/keys"
mkdir -m 700 "$GNUPGHOME"
get() {
  curl --disable --fail --silent --show-error --retry 3 --user-agent curl "$1" -o "$2"
}
get https://tug.org/texlive/files/texlive.asc key.asc
gpg --batch --import key.asc
archive() {
  local name=texlive-20260301-$1.tar.xz
  get "$base/$name.sha512" "$name.sha512"
  get "$base/$name.sha512.asc" "$name.sha512.asc"
  gpg --batch --assert-signer "$key" --verify "$name.sha512.asc" "$name.sha512"
  printf '%s  %s\n' "$2" "$name" | cmp - "$name.sha512"
  if [[ ! -f $name ]]; then get "$base/$name" "$name"; fi
  sha512sum --check "$name.sha512"
}
archive extra bde992edb7cbaa119c79bfc73697203dfb6bb7d04488d8e50085c06ebbe241f9ef3d161afb996a814c3d1e35bc2cbfe6a957beb5dfcdcfcc7e0cc827b32c5fc3
archive texmf 0b8f87622e4b9e31d4bd8c7720376aa9685e5ee299c896e3e1660459546a31e11508946f2c40a71671944c8b467483e5d4d859ff17698d239c7d5aced65d4a6b
