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

Set `UNITEX_URL`, `UNITEX_SECRET` (`openssl rand -hex 32`), and `POSTGRES_PASSWORD` (`openssl rand -hex 24`) in `.env`, then start the containers. To try it on your own computer, use `http://localhost:3000` as `UNITEX_URL`.

```sh
docker compose up -d --build
docker compose logs server
```

Open `UNITEX_URL` and create the first account using the setup code printed in the server log.

See the [self-hosting guide](docs/SELF_HOSTING.md) for reverse proxies (Caddy and nginx), accounts and OpenID Connect, S3 file storage, backups, upgrades, and troubleshooting.

## License

[MIT](LICENSE)
