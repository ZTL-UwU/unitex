<img src="assets/icon.svg" width="64" height="64" alt="">

# unitex

Created in [T3 Code](https://t3.codes).

A realtime collaborative editor for LaTeX and Typst, for the web and the desktop. It is at an early stage. See the [architecture](docs/ARCHITECTURE.md) and the [plan](docs/IMPLEMENTATION_PLAN.md).

## Development

You need Node.js 26 (the exact version is in `.node-version`) and [Bun](https://bun.com/docs/installation) 1.5.

```sh
bun install
bun run --filter @unitex/web dev   # web app at http://localhost:5173
bun run build                      # build everything
bun run licences                   # check dependencies and the last shell builds
bun run licences:off               # build and check the web app without either LaTeX engine
bun run verify                     # all CI checks, including both builds
```

The first `bun run verify` downloads Chromium for Playwright. [AGENTS.md](AGENTS.md) describes the layout and conventions.

### With the server

The web app alone keeps projects in the browser. Accounts, sharing and realtime editing need the server and a Postgres database, which can run in Docker:

```sh
docker run -d --name unitex-dev-db -p 127.0.0.1:5432:5432 \
  -e POSTGRES_USER=unitex -e POSTGRES_PASSWORD=unitex postgres:18-alpine

cat > apps/server/.env <<EOF
UNITEX_URL=http://localhost:3000
UNITEX_SECRET=$(openssl rand -hex 32)
DATABASE_URL=postgres://unitex:unitex@localhost:5432/unitex
EOF
```

Then run these in two terminals:

```sh
bun run --filter @unitex/web build --watch   # builds the web app after each change
bun run --filter @unitex/server dev          # server at http://localhost:3000, restarts after each change
```

Open http://localhost:3000 and create the first account with the setup code that the server prints. The server serves the web app's last build, so reload the page to see a change. The web app at port 5173 does not use the server.

The server creates and updates its tables when it starts. All its settings are in the [architecture](docs/ARCHITECTURE.md#settings). After a restart of your computer, `docker start unitex-dev-db` starts the database again.

## Self-hosting

You need Docker with the Compose plugin.

```sh
git clone https://github.com/ZTL-UwU/unitex.git
cd unitex
cp .env.example .env
```

Set `UNITEX_URL`, `UNITEX_SECRET` (`openssl rand -hex 32`), and `POSTGRES_PASSWORD` (`openssl rand -hex 24`) in `.env`, then start the containers. To try it on your own computer, use `http://localhost:3000` as `UNITEX_URL`.

```sh
docker compose up -d --build
docker compose logs server
```

Open `UNITEX_URL` and create the first account using the setup code printed in the server log.

See the [self-hosting guide](docs/SELF_HOSTING.md) for reverse proxies (Caddy and nginx), accounts and OpenID Connect, S3 file storage, backups, upgrades, and troubleshooting.

## License

[MIT](LICENSE)
