# Desktop releases

1. Set the version in `apps/desktop/package.json`. Keep the product name `unitex`, ID `org.unitex.desktop` and internal origin `app://unitex` stable across versions. Check ownership of the reverse-domain ID before the first public release.
2. Run `bun run verify`. Try **Installers** manually on that commit in Actions. Changes to packaging also run it on pull requests. A tag such as `v1.2.3` runs it again, so match the tag to the desktop version.
3. Require four green jobs. Download the artifacts within seven days, unpack each separately and compare the SHA-256 sums with its `SHA256SUMS` using `sha256sum -c SHA256SUMS`, `shasum -a 256 -c SHA256SUMS` or PowerShell's `Get-FileHash`. Job logs give the sizes in bytes. Check the downloaded builds on clean machines, including the operating system's download warnings.
4. Decide whether to publish those exact files and checksums. The workflow has read access and creates no release.

For a local build on the target CPU, use the repository's Node and Bun versions, then `bun ci`, `bun run --filter @unitex/desktop build` and `node apps/desktop/installers.ts`. Each run replaces `node_modules/.cache/installers`. Linux and Windows target x64. Each Mac runner builds its own architecture. The Linux RPM needs separate rpmbuild tooling and installation tests, so it is outside this set.

We compared electron-builder 26.18.0 with Electron Forge 8.1.2 and @electron/packager 20.3.1. Packager creates the application directory. Forge adds makers and a fuse plugin, with additional tooling needed for AppImage and NSIS. Builder covers DMG, per-user NSIS and Debian with AppArmor, and supplies the pinned AppImage tools. The script builds the image with a direct AppRun launcher. It uses the lockfile, the Electron npm package's checksums, the repository SVG and a checked-in sans-serif font. Package lifecycle scripts stay off. Timestamps and signatures can change the output bytes.

## Installation and removal

- **Debian and Ubuntu.** Install the local file with `sudo apt install ./unitex-*.deb`. On Ubuntu 24.04 and later, the package loads an AppArmor profile permitting user namespaces for `/opt/unitex/unitex`. Remove with `sudo apt purge unitex`. A local file lacks a repository signature.
- **AppImage.** Restore the executable bit after download with `chmod +x unitex-*.AppImage`. Run it directly on systems with FUSE and unrestricted user namespaces. Delete the image to remove it. There is no system trust prompt guaranteed on Linux. Where Ubuntu restricts user namespaces, unitex stops and recommends the Debian package.
- **macOS.** Copy unitex from the matching disk image to Applications. Ad-hoc signing allows local execution on Apple silicon. Gatekeeper may block downloaded builds because it cannot verify the developer or notarisation. Remove the app by moving it to Trash.
- **Windows.** The one-click installer uses the current user's Programs folder. SmartScreen may warn of an unrecognised app and unknown publisher. Uninstall from Installed apps.

The tests compare the project database before and after removal. User data stays under `~/.config/unitex` (or XDG_CONFIG_HOME), `~/Library/Application Support/unitex` or `%APPDATA%\unitex`. The AppImage test uses a separate profile.

### AppImage on Ubuntu with restricted user namespaces

Prefer the Debian package. The AppImage's changing mount path cannot use the Debian profile directly. To use the image instead, verify the checksum and extract it into an empty working directory. Use the following only when no Debian package or previous installation occupies these paths. Keep the executable and profile root-owned.

```sh
./unitex-*.AppImage --appimage-extract
sudo mv squashfs-root /opt/unitex
sudo chown -R root:root /opt/unitex
sudo install -m 644 /opt/unitex/resources/apparmor-profile /etc/apparmor.d/unitex
sudo apparmor_parser -r /etc/apparmor.d/unitex
/opt/unitex/AppRun
```

To remove that installation, unload the profile with `sudo apparmor_parser -R /etc/apparmor.d/unitex`, then remove that profile file and the extracted directory. Keep Chromium's sandbox and the system's namespace restrictions enabled.

## Signing later

The workflow passes no secrets. For a trusted release build only, put the following secrets in a protected environment and expose the appropriate set as environment variables to the packaging step. Set `UNITEX_SIGN=1` in that step. Keep pull requests out of that environment.

- macOS needs `CSC_LINK` (base64 Developer ID Application certificate and private key in a P12) and `CSC_KEY_PASSWORD`. Notarisation needs an App Store Connect key in `APPLE_API_KEY` (path of the `.p8` file), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. This selects distribution signing, hardened runtime and notarisation of the app. The hardened runtime allows only just-in-time compilation, set in `entitlements.mac.plist`. Nothing has run with it yet, so try compiling and the language servers in the first signed build. Validate the stapled app with `xcrun stapler validate` and assess it with `spctl`.
- Windows needs `WIN_CSC_LINK` (base64 PFX) and `WIN_CSC_KEY_PASSWORD` for a file-based Authenticode identity. Check both the installer and installed program with `Get-AuthenticodeSignature`. Since June 2023, publicly trusted certificates keep their key in hardware or a cloud service, so a new one comes without a PFX. Those need a change to `installers.ts`: `win.azureSignOptions` for Microsoft's service, or the provider's own tool.

## Later work

There are no protocol or file associations yet. Signing in with a server's provider needs none: the browser hands the answer to a port of `127.0.0.1`, as [the architecture](ARCHITECTURE.md#servers-of-the-desktop-app) describes. Links or files that open the app would need a scheme of their own, because the internal origin `app://unitex` must never change, and cold starts, second launches and macOS open-url events would have to reach the right window.

Automatic updates need a trusted host for signed artifacts and version metadata. The client must verify the download, handle failures and allow rollback. Installation must wait for edits to be saved and storage to shut down.

Flatpak and Snap need a way to discover and run the host's compilers and language servers outside confinement. Design a narrowly scoped host service or portal with access to the selected project files, cancellation and the existing shell-escape approvals. Test Chromium's own sandbox inside each confinement model.
