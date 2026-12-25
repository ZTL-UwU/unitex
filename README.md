<img src="assets/icon.svg" width="64" height="64" alt="">

# unitex

Created in [T3 Code](https://t3.codes).

A realtime collaborative editor for LaTeX and Typst, for the web and the desktop. It is at an early stage: only the workspace exists so far. See the [architecture](docs/ARCHITECTURE.md) and the [plan](docs/IMPLEMENTATION_PLAN.md).

## Development

You need Node.js 26 (the exact version is in `.node-version`) and [pnpm](https://pnpm.io/installation).

```sh
pnpm install
pnpm dev --filter @unitex/web   # web app at http://localhost:5173
pnpm build                      # build everything
pnpm run licences               # check dependencies and the last shell builds
pnpm licences:off               # build and check the web app without Texyon
pnpm check                      # all CI checks, including both builds
```

The first `pnpm check` downloads Chromium for Playwright. [AGENTS.md](AGENTS.md) describes the layout and conventions.

## Self-hosting

You need Docker with the Compose plugin.

```sh
git clone https://github.com/ZTL-UwU/unitex.git
cd unitex
cp .env.example .env
```

Open `.env` and set `UNITEX_URL`, `UNITEX_SECRET` and `POSTGRES_PASSWORD`:

```sh
openssl rand -hex 32   # for UNITEX_SECRET
openssl rand -hex 24   # for POSTGRES_PASSWORD
```

For a local test without a reverse proxy, set `UNITEX_URL=http://localhost:3000`. On a public server, use `https://...` behind a reverse proxy and set `UNITEX_TRUSTED_PROXIES`.

Start the server and Postgres:

```sh
docker compose up -d --build
docker compose logs server
```

The log prints a setup code when there is no account yet. Open `UNITEX_URL` (or `http://127.0.0.1:3000` locally) and create the first account with that code. It becomes the administrator.

To upgrade later, pull the new revision and rebuild. Database and uploaded files stay in named Docker volumes.

```sh
git pull
docker compose up -d --build
```

## License

[MIT](LICENSE)
