# Self-hosting unitex

Run unitex on your own Linux server with Docker Compose.

## What you need

- **Machine:** any Linux server (`x86_64` or `arm64`). Browsers compile Typst and LaTeX (Texyon) locally in WebAssembly, so the server only handles accounts, projects, file storage, and package caching.
- **Memory:** at least 2 GB RAM. At idle, the server container uses about 70 MiB and Postgres about 28 MiB; under load, eight concurrent 50 MiB uploads bring the server to 800–920 MiB, so do not cap the server container at 1 GB.
- **Disk:**
  - Container images: about 940 MB (487 MB for the server image and 449 MB for `postgres:18.7-alpine`), plus temporary build cache while building.
  - Package cache: up to 4 GB by default (`UNITEX_PACKAGES_MAX_GB=4`; a full Texyon TeX Live mirror is about 1.9 GB).
  - Uploaded project files (up to 50 MiB each), Postgres data, and backups.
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
- **Compression:** unitex serves static files uncompressed. The proxy compresses JavaScript, CSS, WebAssembly, and uncompressed fonts, without compressing HTTP `Range` responses (Texyon fetches TeX Live packages using `Range` requests that return `206 Partial Content`).
- **HSTS:** sets `Strict-Transport-Security`.
- **Client IP forwarding:** sets `X-Forwarded-For` so clients cannot forge it. Match `UNITEX_TRUSTED_PROXIES` in `.env` to the number of reverse proxies in front of unitex (usually `1`). If the number is too low, unitex sees the proxy's address for every user and everyone shares one rate limit. If the number is too high, clients can forge earlier entries in `X-Forwarded-For` and bypass rate limits.
- **Security headers:** do not add or override `Content-Security-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `Referrer-Policy`, or `X-Content-Type-Options`. unitex sends its own policies per route (including narrower policies for its WebAssembly compiler workers) and breaks if a proxy replaces them.

### Caddy

```caddyfile
unitex.example {
	header Strict-Transport-Security "max-age=31536000"

	@no_range {
		not header Range *
	}
	encode @no_range zstd gzip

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

`proxy_set_header X-Forwarded-For $remote_addr;` discards any forged header when nginx faces the internet directly (use `UNITEX_TRUSTED_PROXIES=1`). If another trusted proxy sits in front of nginx, use `$proxy_add_x_forwarded_for` and increase `UNITEX_TRUSTED_PROXIES` to match. nginx's `gzip` module never compresses `206 Partial Content` responses, so Texyon range requests stay uncompressed.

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
docker compose exec server node dist/main.js reset-password user@unitex.example
```

This prints a new random password and ends all active sessions for that account. It only works for accounts created with a password.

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

Moving existing files between local disk and S3 is not automatic. On disk, files are sharded under `files/<first-2-hex-chars>/<sha256>`; in S3, objects are stored flat under `<prefix><sha256>`.

## Optional TeX Live files for LuaLaTeX

Texyon works as before without these files. The new engine needs its own bundle.
Build on Linux with 15 GB free, Node from `.node-version`, Python 3.13 or later,
Bash, curl, xz, GNU coreutils and GnuPG with `--assert-signer`.
Use a disk for temporary files. The download alone is 5 GB.

```sh
TMPDIR=/path/on/disk bash tooling/texlive/build.sh /path/to/engine /srv/texlive
```

The first folder contains `host.mjs` and `host.wasm`. The second must be new.
Allow 2 GB on the server for about 22,200 objects.
Keep its `version` file with the engine.

### Serve a local copy

Set `UNITEX_TEXLIVE_FOLDER=/srv/texlive`
in `.env` and restart the server. For Compose, add this mount to the server's
volumes in `compose.override.yaml` and run `docker compose up -d`:

```yaml
services:
  server:
    volumes:
      - /srv/texlive:/srv/texlive:ro
```

The files are public. Keep them separate from uploads and the package cache.
After an engine change build again, copy new objects alongside the old ones
and update the version with the engine. Old tabs still need the old objects.
See [the bundle report](spikes/R5-texlive.md) for sizes, licences and checks.

### Serve from a mirror

Instead of setting `UNITEX_TEXLIVE_FOLDER`, set `UNITEX_TEXLIVE_URL` to the
HTTPS folder containing the objects and `UNITEX_TEXLIVE_VERSION` to the hash
in `version`. Restart the server. Any plain HTTPS host works. Only the server
contacts it. The server checks each hash and keeps the most recently used
files under `texlive-cache` in its data folder, up to
`UNITEX_TEXLIVE_CACHE_MB` (2048 MB by default). Keep this folder separate
from the package cache. Change the pin together with the engine.

### Publish to Cloudflare R2

1. [Create a Standard bucket](https://developers.cloudflare.com/r2/buckets/create-buckets/)
   just for these public files. Under Settings, [connect a custom domain](https://developers.cloudflare.com/r2/buckets/public-buckets/)
   in your Cloudflare zone. Leave `r2.dev` off. It has rate limits and no cache.
2. [Add a Cache Rule](https://developers.cloudflare.com/cache/how-to/cache-rules/examples/cache-everything/)
   matching just that hostname. Make all files eligible for cache and respect
   the origin's cache headers. The hash names have no extension and are missed
   by the default rules.
3. [Create an R2 API token](https://developers.cloudflare.com/r2/api/tokens/)
   with Object Read & Write for this bucket alone. Use the access key, secret
   and S3 endpoint in [rclone config](https://developers.cloudflare.com/r2/examples/rclone/).
   Name the S3 remote `r2` and choose Cloudflare as provider. Keep credentials
   in rclone's configuration outside the repository or in its environment.
   The unitex server needs none of them.
4. From the repository root, replace `bucket` with the bucket name and run

   ```sh
   node tooling/texlive/upload.mjs /srv/texlive r2:bucket
   ```

   This checks the files, skips existing objects and copies the manifest last.
   Repeat after an interruption. Versions share unchanged objects. Set the
   server URL to the custom domain with `https://` and pin the printed hash.

[R2 Standard includes](https://developers.cloudflare.com/r2/pricing/) 10 GB-month
of storage, one million Class A operations (including writes) and ten million
Class B operations (including reads) per month. Usage above these amounts is
billed. Egress is free.

## Backup and restore

Back up three things:

1. **Postgres** (accounts, projects, permissions, and file records).
2. **Uploaded files** in `/data/files` inside the `unitex_data` volume (or your S3 bucket if using S3). The caches in `/data/packages` and `/data/texlive-cache` need no backup.
3. **`.env`**, which holds `POSTGRES_PASSWORD` and `UNITEX_SECRET` (losing `UNITEX_SECRET` signs every user out).

**Order while the server is running:** dump Postgres first, then archive `files/`. Because unitex writes an uploaded file before inserting its row in Postgres, every file referenced in the database dump is already on disk; any extra file uploaded while archiving `files/` is harmless and removed by the daily clean-up once it is over 24 hours old.

### Take a backup

```sh
mkdir -p backups
STAMP=$(date -u +%Y%m%dT%H%M%SZ)

# 1. Dump Postgres in custom format
docker compose exec -T postgres pg_dump -U unitex -d unitex -Fc > "backups/db-${STAMP}.dump"

# 2. Archive uploaded files (skipping the packages/ cache)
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

4. Restore `files/` into the `unitex_data` volume (runs as the container's `node` user so file ownership matches):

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
- **`Files can't be kept in ...` or `Packages can't be kept in ...`**: the server could not write to `/data` (check volume permissions for uid `1000`) or could not put, read, list, and delete in the S3 bucket (check endpoint, bucket name, credentials, and key permissions).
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
