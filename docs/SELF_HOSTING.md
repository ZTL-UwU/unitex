# Self-hosting unitex

Run unitex on your own Linux server with Docker Compose.

## What you need

- **Machine:** any Linux server (`x86_64` or `arm64`). Browsers compile Typst and LaTeX (Texyon or LuaLaTeX) locally in WebAssembly, so the server only handles accounts, projects, and file storage. Packages for both come [straight from their original sites](#where-browsers-get-packages).
- **Memory:** at least 2 GB RAM. At idle, the server container uses about 80 MiB and Postgres about 28 MiB. Eight uploads of 50 MiB at once bring the server to about 700 MiB, or 950 MiB with S3, so do not cap its container at 1 GB without swap. With less memory it frees some earlier: 256 MB with 512 MB of swap were enough, but took 11 s instead of 2 s. Downloads are passed on in parts and need little.
- **Disk:**
  - Container images: about 940 MB (487 MB for the server image and 449 MB for `postgres:18.7-alpine`), plus temporary build cache while building.
  - TeX Live's files for LuaLaTeX, if you [add them](#optional-tex-live-files-for-lualatex): 2 GB.
  - Uploaded project files (up to 50 MiB each), Postgres data, and backups. In Postgres, a project takes its text and its history, which is usually far below its limit of 32 MiB. It can be more if there is little in it that can be left out.
- **Docker:** Docker Engine with the Compose plugin (`docker compose`).
- **Domain:** a domain name pointing to your server. HTTPS is required for every address except `localhost`, because browsers only allow Web Crypto hashing in secure contexts and unitex refuses non-HTTPS addresses elsewhere.

## Install

1. Clone the repository and copy the example environment file:

   ```sh
   git clone https://github.com/ZTL-UwU/unitex.git
   cd unitex
   cp .env.example .env
   ```

2. Generate secrets for `.env`:

   ```sh
   openssl rand -hex 32   # UNITEX_SECRET
   openssl rand -hex 24   # POSTGRES_PASSWORD
   ```

3. Edit `.env` and set the required values:

   ```dotenv
   UNITEX_URL=https://unitex.example
   UNITEX_SECRET=<64-hex-char secret>
   POSTGRES_PASSWORD=<48-hex-char password>
   UNITEX_TRUSTED_PROXIES=1
   ```

   - `UNITEX_URL` must be the exact public origin with no trailing path. For a local test without a reverse proxy, use `http://localhost:3000` and leave `UNITEX_TRUSTED_PROXIES=0`.
   - `POSTGRES_PASSWORD` should use hex or alphanumeric characters so it is safe inside `DATABASE_URL`.

4. Build and start the server and Postgres:

   ```sh
   docker compose up -d --build
   ```

5. Verify the server is healthy and read the one-time setup code from its log:

   ```sh
   curl -fsS http://127.0.0.1:3000/api/health
   docker compose logs server
   ```

   When no account exists yet, the log prints:

   ```text
   There is no account yet. The first one becomes the administrator and needs this setup code: <code>
   ```

6. Set up HTTPS with a reverse proxy (below), open `https://unitex.example`, and create the first account with that setup code. The first account becomes the administrator. Administrators can manage server invitations, but cannot access other users' projects.

## HTTPS with a reverse proxy

By default `compose.yaml` binds unitex to `127.0.0.1:3000` (configurable with `UNITEX_BIND_ADDRESS` and `UNITEX_PORT`). Put Caddy or nginx in front to terminate TLS.

Both examples below satisfy unitex's requirements:

- **WebSockets:** collaborative editing uses `wss://unitex.example/api/v1/projects/<id>/sync`. Connections stay open for hours, the server pings every 10 seconds, and a single message can be up to about 21 MB.
- **Large uploads:** file uploads can be up to 50 MiB and take up to 30 minutes; new-project requests can be up to 20 MiB. Request bodies are streamed without buffering.
- **Compression:** unitex serves static files uncompressed. The proxy compresses JavaScript, CSS, WebAssembly, and uncompressed fonts.
- **HSTS:** sets `Strict-Transport-Security`.
- **Client IP forwarding:** sets `X-Forwarded-For` so clients cannot forge it. Match `UNITEX_TRUSTED_PROXIES` in `.env` to the number of reverse proxies in front of unitex (usually `1`). If the number is too low, unitex sees the proxy's address for every user and everyone shares one rate limit. If the number is too high, clients can forge earlier entries in `X-Forwarded-For` and bypass rate limits.
- **Security headers:** do not add or override `Content-Security-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `Referrer-Policy`, or `X-Content-Type-Options`. unitex sends its own policies per route (including narrower policies for its WebAssembly compiler workers) and breaks if a proxy replaces them.

### Caddy

```caddyfile
unitex.example {
	header Strict-Transport-Security "max-age=31536000"

	encode zstd gzip

	reverse_proxy 127.0.0.1:3000
}
```

Caddy obtains TLS certificates automatically, proxies WebSockets and large uploads without buffering, and strips client-supplied `X-Forwarded-For` headers by default before appending the real client IP. Set `UNITEX_TRUSTED_PROXIES=1` in `.env`.

### nginx

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    listen [::]:80;
    server_name unitex.example;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name unitex.example;

    ssl_certificate /etc/letsencrypt/live/unitex.example/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/unitex.example/privkey.pem;

    add_header Strict-Transport-Security "max-age=31536000" always;

    client_max_body_size 50m;
    client_body_timeout 1800s;

    gzip on;
    gzip_vary on;
    gzip_proxied any;
    gzip_min_length 1024;
    gzip_types
        text/plain
        text/css
        text/javascript
        application/javascript
        application/json
        application/wasm
        image/svg+xml
        font/ttf
        font/otf;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;

        proxy_request_buffering off;
        proxy_read_timeout 1800s;
        proxy_send_timeout 1800s;
    }
}
```

`proxy_set_header X-Forwarded-For $remote_addr;` discards any forged header when nginx faces the internet directly (use `UNITEX_TRUSTED_PROXIES=1`). If another trusted proxy sits in front of nginx, use `$proxy_add_x_forwarded_for` and increase `UNITEX_TRUSTED_PROXIES` to match.

## On Fly.io, with Neon and R2

This runs the server without a machine of your own, and small groups cost little
or nothing. Check the current prices of [Fly.io](https://fly.io/docs/about/pricing/),
[Neon](https://neon.com/pricing) and [R2](https://developers.cloudflare.com/r2/pricing/)
first. [fly.toml](../fly.toml) has the settings. It starts one machine that never
stops, because **only one server may run** and people stay connected to it. It has
256 MB of memory. Raise `memory` in `fly.toml` if it gets slow or restarts.

You need:

- A **Neon** project with Postgres 18, in a region near the machine. Take the
  connection string with *Connection pooling* turned off, so without `-pooler`
  in the host. unitex holds locks that a pooler loses.
- A private bucket for [uploaded files](#files-on-s3). The machine's disk is
  emptied whenever it starts.
- For LuaLaTeX, a second [bucket with TeX Live's files](#a-bucket).

1. Choose a name, which also becomes the address, and a region. The region is
   `primary_region` in `fly.toml`.

   ```sh
   fly apps create <name>
   ```

2. Write the settings into a file outside of the repository that only you can
   read, and delete it afterwards:

   ```dotenv
   UNITEX_URL=https://<name>.fly.dev
   UNITEX_SECRET=<openssl rand -hex 32>
   DATABASE_URL=<connection string>
   UNITEX_S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
   UNITEX_S3_REGION=auto
   UNITEX_S3_BUCKET=<bucket for uploaded files>
   UNITEX_S3_ACCESS_KEY_ID=<key that may read and write>
   UNITEX_S3_SECRET_ACCESS_KEY=<its secret>
   UNITEX_TEXLIVE_S3_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
   UNITEX_TEXLIVE_S3_REGION=auto
   UNITEX_TEXLIVE_S3_BUCKET=<bucket with TeX Live>
   UNITEX_TEXLIVE_S3_ACCESS_KEY_ID=<key that may only read>
   UNITEX_TEXLIVE_S3_SECRET_ACCESS_KEY=<its secret>
   UNITEX_TEXLIVE_VERSION=<version>
   ```

   ```sh
   fly secrets import --stage --app <name> < settings.env
   ```

3. Deploy, always with `--ha=false`, or Fly.io starts two servers:

   ```sh
   fly deploy --app <name> --ha=false
   fly logs --app <name> --no-tail
   ```

   The log has the setup code for the first account.

**Your own domain:** set `UNITEX_URL` to it from the start, because sign-ins,
invitations and offline copies belong to one address. After the first deploy, run
`fly certs add <domain> --app <name>` and add the DNS records that it shows. With
Cloudflare, choose *DNS only*. Its proxy would be one more in front of unitex, and
`UNITEX_TRUSTED_PROXIES` would be wrong.

To update, take a backup and repeat step 3. To reset a password, use
`fly ssh console --app <name> --command "bun dist/main.js reset-password <email>"`.

A database that nobody uses falls asleep, which saves Neon's compute hours.
unitex leaves it alone once nobody has edited for a minute, also with projects
open. `/api/health` asks the database, so don't have a monitor call it. Use
`/api/version`.

**Backup:** Neon keeps only a short history on its free plan. Dump the database
regularly with Postgres 18's `pg_dump -Fc`. R2 has no versions of files, so a
dump that is older than a day can refer to files that people have deleted since.

## Accounts

Control who can create accounts with `UNITEX_SIGN_UP` in `.env`:

- `invitation` (default): project owners can create single-use project invitation links (valid for 7 days by default, or for 1 day, 30 days or until used or revoked) that let the recipient create an account and join the project. The administrator can create server-wide invitation links that grant an account without a project.
- `open` lets anyone create an account with Google, your OpenID Connect provider, or an email address and password (at least 10 characters).
- `oidc` lets people from the provider configured with `UNITEX_OIDC_ISSUER` create an account without an invitation. It requires that provider. People using the Google button or a password still need an invitation.

The first account always needs the setup code from the server log. Once someone has an account, they can sign in again without an invitation. An address already in use belongs to the original sign-in method. Use that method to sign in.

### Google

You can offer Google on its own or alongside OpenID Connect. With `invitation` or `oidc`, new Google accounts need an invitation. With `open`, anyone with a verified Google address can join.

1. In the [Google Cloud console](https://console.cloud.google.com/), select or create a project. Open **Google Auth platform → Branding** and choose **Get started** if prompted. Configure the [consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent) with an app name, support email, audience and contact address. For an external app in testing, add test users under **Audience**. When ready, publish it for your intended audience. unitex requests only `openid`, `email` and `profile`.
2. Under **Clients**, choose **Create client** and select **Web application**. Both the web and desktop apps use this client. Under **Authorized redirect URIs**, add exactly `<UNITEX_URL>/api/v1/auth/callback/google`, replacing `<UNITEX_URL>` with the public address, for example `https://unitex.example/api/v1/auth/callback/google`. Include the port if there is one and leave off the trailing slash. [Google requires HTTPS except on localhost](https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation).
3. Create the client. Copy its ID and secret to `UNITEX_GOOGLE_CLIENT_ID` and `UNITEX_GOOGLE_CLIENT_SECRET` in the server’s `.env`. Keep the secret on the server. Run `docker compose up -d` to apply the change.

If you already use Google as `UNITEX_OIDC_ISSUER`, keep that configuration for existing accounts. The new button uses a separate identity and cannot open those accounts. The `oidc` policy still trusts everyone admitted by your configured issuer, including Google if you set it there.

### OpenID Connect

Register this exact callback URL at your identity provider:

```text
https://unitex.example/api/v1/auth/callback/oidc
```

Set these variables in `.env` (the first three are required together):

```dotenv
UNITEX_OIDC_ISSUER=https://idp.example
UNITEX_OIDC_CLIENT_ID=<client-id>
UNITEX_OIDC_CLIENT_SECRET=<client-secret>
UNITEX_OIDC_NAME=SSO
```

Recreate the container (`docker compose up -d`) to apply changes.

unitex does not send email and does not verify email addresses, so signing in through OpenID Connect never links to an existing password account with the same address. If the provider is unreachable, unitex keeps running and password sign-in continues to work.

### Resetting a password

Because unitex has no mail server, the operator resets forgotten passwords from the shell:

```sh
docker compose exec server bun dist/main.js reset-password user@unitex.example
```

This prints a new random password and ends all active sessions for that account. It only works for accounts created with a password.

## Where browsers get packages

Browsers download these themselves. They cost your server no traffic and no disk,
and there is nothing to set:

| From | What |
|---|---|
| `packages.typst.org` | Typst's packages |
| `cdn.jsdelivr.net` | A font for Typst documents with Chinese, Japanese or Korean text, once 16 MB |
| `bundles.texyon.org` | TeX Live for Texyon, in small parts |

So the browsers of your users need to reach these sites. They see the IP address
of whoever builds a document, which package it needs and the address of your
server, but not the document. There is no setting for a mirror.
Older versions kept these files in `/data/packages`, which you can delete.

## Files on S3

By default, uploaded files are stored on local disk in the `unitex_data` volume under `/data/files`. To store them in an S3-compatible bucket instead, set these four variables together in `.env`:

```dotenv
UNITEX_S3_ENDPOINT=https://s3.example
UNITEX_S3_BUCKET=unitex-files
UNITEX_S3_ACCESS_KEY_ID=<access-key>
UNITEX_S3_SECRET_ACCESS_KEY=<secret-key>
```

Optional S3 settings:

- `UNITEX_S3_REGION`: region name (default `us-east-1`).
- `UNITEX_S3_PREFIX`: key prefix inside the bucket (no leading slash).
- `UNITEX_S3_ADDRESSING`: `path` (default, path-style URLs) or `host` (virtual-hosted-style URLs).

The access key needs these permissions on the bucket and its objects:

- `s3:PutObject` (store uploads)
- `s3:GetObject` (read files and existence checks)
- `s3:DeleteObject` (unused-file clean-up)
- `s3:ListBucket` (list objects for clean-up and distinguish missing keys from a missing bucket)

At startup, unitex writes, reads, lists, and deletes a small test object and refuses to start if any of these fail.

### Files straight to and from the bucket

The web and desktop apps exchange files with the bucket themselves, and the server only signs the links. That saves it memory, CPU time and traffic. So `UNITEX_S3_ENDPOINT` has to be an address that people's computers can reach, with `https://` if `UNITEX_URL` has it, and the bucket needs a CORS policy. On Cloudflare R2 it is under **Settings > CORS policy**:

```json
[
  {
    "AllowedOrigins": ["https://unitex.example"],
    "AllowedMethods": ["GET", "PUT"]
  }
]
```

The origin is `UNITEX_URL`, without a slash at the end. The server tries all this when it starts, and stops with a message if something is missing. Someone in a network that blocks the bucket can edit, but gets and sends no files.

TeX Live's files also go straight from their [bucket or web address](#optional-tex-live-files-for-lualatex) to the browser. A bucket for them needs the same policy, with `GET` only.

The server still decides who may have or send a file. Each link is for one file and works for 60 seconds, for anyone who has it. One for an upload takes only as many bytes as the app announced, at most 50 MiB. Links contain the ID of the access key, and never its secret.

Moving existing files between local disk and S3 is not automatic. On disk, a file is `files/<project>/<first-2-hex-chars>/<sha256>`; in S3, its key is `<prefix><project>/<sha256>`.

## Licences and source downloads

This is our reading of the licences, not legal advice.

### The engines in the web app

The default image serves all three LaTeX engines to browsers, even if you never
configure a TeX Live folder. Keep `/third-party-notices.txt` accessible. Open
the notices from About as a visitor and check that the source downloads work
without extra payment or a separate account. If you pass the image on, give
recipients the same notices and directions with it. That includes
`/usr/local/share/licenses/bun.txt`: Bun, which runs the server, contains parts
under the LGPL.

- LuaHBTeX as built here is GPL 3 or later because it includes MetaPost's
  library. realtime-tex and unitex TeX each contain a build of their own. The
  realtime-tex core uses MIT and BSD licences. For each of the two, offer the
  exact `-source.tar` archive named at the top of the notices, from the release
  linked there. It contains our changes and build scripts. GitHub's automatic
  source archives of the unitex repository alone do not contain them all.
- The browser drivers share BibTeX under the MIT licence. Those of realtime-tex
  and unitex TeX also include MakeIndex. Keep its distribution notice and the
  directions for downloading its TeX Live 2026 sources and
  [build files](../packages/compiler-rtex/makeindex) with the executable.
  These files are separate from the engine source archive.
- Texyon is AGPL 3 or later. Keep its separate source link to the exact
  revision in the notices.

Under [GPL 3, section 6(d)](https://www.gnu.org/licenses/gpl-3.0.html#section6)
you can point to another server with equivalent access. You remain responsible
for availability. Keep a copy for each version you distribute and provide
your own download if users cannot reach the release. If you change an engine,
include the changes, their dates and the scripts needed to rebuild it in the
corresponding source. Update the directions beside the download.

To build and start the Compose image without these engines, put
`UNITEX_RTEX=off`, `UNITEX_TEX=off` and `UNITEX_TEXYON=off` in your Compose
environment file and run `docker compose up -d --build`. Compose passes them as
build arguments.
To omit only one engine, set only its switch to `off`. For a standalone web
build, use the same switches:

```sh
UNITEX_RTEX=off UNITEX_TEX=off UNITEX_TEXYON=off bun run --cwd apps/web build
```

Each switch defaults to `on`. Setting one on a running container leaves the
files in that image unchanged.

### The TeX Live files you serve separately

Your server does not pass on Texyon's TeX Live file or Typst's packages.
Browsers get those [from their original sites](#where-browsers-get-packages).

The LuaLaTeX bundle below is outside the app and image. Whether you use a
folder, a private bucket or an HTTPS address, **your server passes files on**.
Keep the package list, copyright notices, licence texts and matching original
release available to users. Check the terms of the packages you serve.
For example, provide complete works or directions to obtain them as required by
the [LaTeX Project Public License](https://www.latex-project.org/lppl/lppl-1-3c/),
retain font notices and offer corresponding source for GPL binaries. The
bundle omits documentation and source trees. Keep the original archives named
in [source.sh](../tooling/texlive/source.sh) and any additional sources needed.
The engine source archive alone does not cover these packages.

The notices in About, which are also at `/third-party-notices.txt`, list the
packages of our bundle with TeX Live's licence labels, and link to the original
release with the texts and sources. If you serve another bundle, write its list
with `node tooling/texlive/licences.mjs <folder>` before you build the app. Keep
the links working for older files you still serve. The list alone contains
neither the texts nor the sources.

## Optional TeX Live files for LuaLaTeX

New LaTeX projects use LuaLaTeX, and realtime-tex builds it exactly in the
browser. People can choose unitex TeX instead, our own engine, which needs
[one more file](#the-format-of-unitex-tex). Both need the files below. Without
them the menu *Engine* says that TeX Live is not on the server, and Texyon
previews these projects approximately.

Build on Linux with 15 GB free, Node from `.node-version`, Python 3.13 or later,
Bash, curl, xz, GNU coreutils and GnuPG with `--assert-signer`.
Use a disk for temporary files. The download alone is 5 GB.

```sh
TMPDIR=/path/on/disk bash tooling/texlive/build.sh /path/to/engine /srv/texlive
```

The first folder contains `host.mjs` and `host.wasm`. After `bun install`, it is
`packages/compiler-rtex/node_modules/@unitex/rtex-engine`. The second must be new.
Its file `version` has to say the same as `texliveVersion` in
`packages/compiler-rtex/src/pinned.ts`, because the app asks for exactly that one.
Allow 2 GB on the server for about 22,500 objects.
Keep its `version` file with the engine.

### The format of unitex TeX

Unitex TeX starts from a LaTeX format of its own, one file of 5.7 MB beside the
others. Without it, whoever chooses this engine reads that the format is not on
the server, and everything else works. Make it from the folder with the files, in
a few seconds:

```sh
node tooling/tex-engine/format.mjs \
  packages/compiler-tex/node_modules/@unitex/tex-engine /srv/texlive /srv/texlive
```

Its name is the hash in `packages/compiler-tex/src/pinned.ts`, which changes with
the engine. So make it again after an update that changes that line, **before**
you start the new version, and keep the old file for tabs that are still open.
For a [bucket](#a-bucket) that has the other files already, upload just this one:

```sh
node tooling/texlive/upload.mjs /srv/texlive tex:bucket --format
```

If you no longer have the folder, get it back from the bucket with
`rclone copy tex:bucket /srv/texlive`, and write `UNITEX_TEXLIVE_VERSION` into
its file `version`.

### Choose where the files lie

The server takes them from one of three places. The files are public and the
same everywhere, so you can move them later by changing the settings.

| Place | Settings |
|---|---|
| A folder on the server | `UNITEX_TEXLIVE_FOLDER` |
| Any bucket with the S3 interface, such as Cloudflare R2, Backblaze B2, Garage or MinIO. It can stay private | `UNITEX_TEXLIVE_S3_ENDPOINT`, `_BUCKET`, `_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY` |
| Any folder on the web that answers over HTTPS | `UNITEX_TEXLIVE_URL` |

Your server only passes on the files of a folder. It sends browsers to a bucket
or a web address, which has to allow `GET` from `UNITEX_URL` in its CORS policy.
The server checks that when it starts. Browsers check the hash of each file.

Run `docker compose up -d` after a change. An update can need new files even if
the engine stays the same. So if `texliveVersion` in
`packages/compiler-rtex/src/pinned.ts` changes, build the files again or copy
them, and add them to the old ones **before** you start the new app. A new folder
from `build.sh` also needs [the format of unitex TeX](#the-format-of-unitex-tex).
Change `version` or `UNITEX_TEXLIVE_VERSION` too. Open tabs go on with the old files.
See [the bundle report](spikes/R5-texlive.md) for sizes, licences and checks.

### A folder on the server

Set `UNITEX_TEXLIVE_FOLDER=/srv/texlive` in `.env`. For Compose, add this mount
to the server's volumes in `compose.override.yaml` and run `docker compose up -d`:

```yaml
services:
  server:
    volumes:
      - /srv/texlive:/srv/texlive:ro
```

### A bucket

1. Create a bucket just for these files. It needs no public access.
2. Create two access keys for this bucket alone: one that may write, for the
   upload, and one that may only read objects, for the server.
3. Install [rclone](https://rclone.org/s3/) and add the bucket's service with
   `rclone config`, here under the name `tex`. Give it the key that may write.
   Rclone keeps it in its own configuration, outside of the repository.
4. From the repository root, with the name of your bucket:

   ```sh
   node tooling/texlive/upload.mjs /srv/texlive tex:bucket
   ```

   It checks the files, copies those that are missing or damaged in the bucket,
   and the manifest last. The format of unitex TeX goes along if it is there.
   Repeat it after an interruption. It prints the version.
5. Set this in `.env`:

   ```
   UNITEX_TEXLIVE_S3_ENDPOINT=https://s3.example
   UNITEX_TEXLIVE_S3_BUCKET=bucket
   UNITEX_TEXLIVE_S3_ACCESS_KEY_ID=<key that may read>
   UNITEX_TEXLIVE_S3_SECRET_ACCESS_KEY=<its secret>
   UNITEX_TEXLIVE_VERSION=<version>
   ```

`UNITEX_TEXLIVE_S3_REGION`, `_PREFIX` and `_ADDRESSING` work as in
[Files on S3](#files-on-s3). To copy into a folder of the bucket, write
`tex:bucket/folder` and set the prefix to `folder`.

Give the bucket a CORS policy as
[above](#files-straight-to-and-from-the-bucket), with `GET` only. It can stay
private: the server hands out links that work for up to seven days. They change
only every three days, so browsers keep the files between builds. If you change
the key or the bucket, leave the old one working for three days, because
browsers may still have its links.

**Cloudflare R2:** the endpoint is `https://<account id>.r2.cloudflarestorage.com`
and the region `auto`. [Create the keys](https://developers.cloudflare.com/r2/api/tokens/)
as R2 API tokens with *Object Read & Write* and *Object Read only*.
[Free each month](https://developers.cloudflare.com/r2/pricing/) are 10 GB of
storage, one million writes and ten million reads. More is billed. Traffic
costs nothing.

**Other services** count differently. The upload writes about 22,500 files and
1.8 GB, which is more than some free plans allow, and some charge for traffic.
Look at the prices for storage, requests and traffic first.

### An address on the web

Put the folder on any web server or behind a public bucket's own domain, by hand
or with `upload.mjs`, whose second argument may be any destination of rclone.
It has to allow `GET` from `UNITEX_URL` in its CORS headers. Let it send
`Cache-Control: public, max-age=31536000, immutable`, so that browsers ask for
each file once.

Then set `UNITEX_TEXLIVE_URL` to the HTTPS address of the folder and
`UNITEX_TEXLIVE_VERSION` to the hash from the local `version` file. The upload
script prints that hash and uploads only the objects named by hashes.

## Backup and restore

Back up three things:

1. **Postgres** (accounts, projects, permissions, and file records).
2. **Uploaded files** in `/data/files` inside the `unitex_data` volume (or your S3 bucket if using S3).
3. **`.env`**, which holds `POSTGRES_PASSWORD` and `UNITEX_SECRET` (losing `UNITEX_SECRET` signs every user out).

**Order while the server is running:** dump Postgres first, then archive `files/`. Because unitex writes an uploaded file before inserting its row in Postgres, every file referenced in the database dump is already on disk; any extra file uploaded while archiving `files/` is harmless and removed by the daily clean-up once it is over 24 hours old.

### Take a backup

```sh
mkdir -p backups
STAMP=$(date -u +%Y%m%dT%H%M%SZ)

# 1. Dump Postgres in custom format
docker compose exec -T postgres pg_dump -U unitex -d unitex -Fc > "backups/db-${STAMP}.dump"

# 2. Archive uploaded files
docker compose exec -T server tar -C /data -czf - files > "backups/files-${STAMP}.tar.gz"

# 3. Copy .env with restricted permissions
install -m 600 .env "backups/env-${STAMP}"
```

Copy the `backups/` files off the machine. With S3, leave out step 2 and turn on versioning for the bucket instead: a restored database may refer to files that the clean-up has deleted since.

### Restore on an empty machine

1. Clone the repository and restore `.env`:

   ```sh
   git clone https://github.com/ZTL-UwU/unitex.git
   cd unitex
   install -m 600 /path/to/env-STAMP .env
   ```

2. Build the server image and start Postgres only, waiting until it is healthy:

   ```sh
   docker compose build server
   docker compose up -d --wait postgres
   ```

3. Restore the database:

   ```sh
   docker compose exec -T postgres pg_restore -U unitex -d unitex --clean --if-exists --no-owner < /path/to/db-STAMP.dump
   ```

4. Restore `files/` into the `unitex_data` volume (runs as the container's `bun` user so file ownership matches):

   ```sh
   docker compose run --rm -T --no-deps --entrypoint sh server -c 'tar -C /data -xzf -' < /path/to/files-STAMP.tar.gz
   ```

5. Start unitex:

   ```sh
   docker compose up -d
   ```

### Daily cron job

Save this as `backup.sh` next to `compose.yaml` and make it executable (`chmod +x backup.sh`). It stops at the first error, so old backups are only deleted after a new one is complete. With S3, leave out the line with `tar`.

```sh
#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
mkdir -p backups
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
docker compose exec -T postgres pg_dump -U unitex -d unitex -Fc > "backups/db-${STAMP}.dump"
docker compose exec -T server tar -C /data -czf - files > "backups/files-${STAMP}.tar.gz"
cp .env "backups/env-${STAMP}"
find backups -type f -mtime +7 -delete
```

Run it every day at 03:15 with `crontab -e`:

```cron
15 3 * * * /path/to/unitex/backup.sh
```

## Upgrade

Take a backup first, then pull the new revision and rebuild:

```sh
git pull
docker compose up -d --build
```

### Going back to an older version

unitex applies pending database migrations automatically when it starts and does not have down-migrations. An older server version skips migrations it does not know about, so it may fail or misbehave against a newer database schema if tables or columns changed. To roll back safely, check out the older revision and restore the backup taken before the upgrade.

### Postgres major versions

`compose.yaml` pins Postgres 18. Minor upgrades (such as 18.7 to 18.8) work in place. A major version upgrade (such as 18 to 19) cannot read the existing data directory: dump the database with `pg_dump` before changing the image, remove or replace the `postgres_data` volume, start the new Postgres container, and restore the dump.

## When something goes wrong

Check the health endpoint and logs first:

```sh
curl -i http://127.0.0.1:3000/api/health
docker compose logs -f server
docker compose logs -f postgres
```

`/api/health` returns `200` with `{"ok":true}`, or `503` with `{"ok":false}` if Postgres does not answer `select 1` within 2 seconds.

### Common messages and fixes

- **`Cannot start:` followed by a variable name** (for example `UNITEX_URL has to start with https://, except on localhost`, `UNITEX_URL has to be only the host, without a path`, or `UNITEX_SECRET has to be at least 32 random characters`): fix the value in `.env` and run `docker compose up -d`.
- **`Files can't be kept in ...`**: the server could not write to `/data` (check volume permissions for uid `1000`) or could not put, read, list, and delete in the S3 bucket (check endpoint, bucket name, credentials, and key permissions).
- **Forgotten setup code (no account created yet):** restart the server to generate a new code and read it from the logs:
  ```sh
  docker compose restart server
  docker compose logs server
  ```
- **Wrong `UNITEX_URL`:** browser requests that change state fail with `Sent from another site`, sign-in cookies do not stick, or OpenID Connect callbacks fail. Set `UNITEX_URL` to the exact scheme, host, and non-default port shown in the browser address bar, then run `docker compose up -d`.
- **Everyone gets `429 Too Many Requests` behind a proxy:** the server logs:
  ```text
  A request came with X-Forwarded-For, but UNITEX_TRUSTED_PROXIES is 0. If this server is behind a proxy, set it, or all people share one rate limit.
  ```
  Set `UNITEX_TRUSTED_PROXIES` to the number of reverse proxies in front of unitex (usually `1`) and run `docker compose up -d`.
- **`Cannot use the sign-in provider <issuer>: ...`**: check `UNITEX_OIDC_ISSUER` and outbound HTTPS connectivity from the `server` container. Password sign-in keeps working meanwhile.
- **`The storage of files failed: ...` or `File <hash> is missing from storage`**: the server returns `503` (`The server cannot store or read files at the moment`). Check disk space on the host or S3 availability.
- **`Lost a database connection: ...`**: check `docker compose logs postgres`. Make sure `DATABASE_URL` connects directly to Postgres and not through a transaction-mode pooler such as PgBouncer.
