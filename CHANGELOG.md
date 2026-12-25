# Changelog

All notable changes to **WishHub** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] — 2026-12-25

### Upgrade from 0.1.1

- **Deploy the API and frontend together.** The wishlist API now returns flat cards. The API migrates existing items on startup.
- Back up PostgreSQL and uploaded files, stop old price workers and preserve the `pgdata`, `avatars` and `wishlist_images` volumes. Review the [upgrade and rollback guide](https://github.com/Rabb1tof/wishhub/blob/v0.2.0/docs/lightweight-rollout.md) before updating.
- Reload open tabs and sign in again after the update.

### Added

- Upload JPEG, PNG or WebP photos up to 5 MiB, or paste an image URL. Uploaded photos follow the wishlist's privacy settings.
- Request product details from Wildberries. Experimental opt-in previews support shared Ozon and Yandex Market links. You can edit the suggestions or fill in the card manually.
- Open conversations full-screen on phones, start a chat from a friend's card and load earlier messages.

### Changed

- A link and a name are enough to save a wish. Photos and prices are optional. Editing one card leaves other people's copies of the same product alone.
- The backend now runs on .NET 11 and EF Core 11. The API image uses Alpine Linux.

### Fixed

- Prevent stale profile edits from overwriting privacy settings and keep reservation details hidden from wishlist owners.
- Coordinate sign-in, token refresh and sign-out across tabs. Recover missed chat updates after a reconnect and allow retrying a failed dialog load.

### Removed

- Server-side browsers, automatic price updates, Hangfire and Redis. Saving a card works even when the store is unavailable.
- The image proxy and processing polls. External photos load directly with the referrer disabled.

## [0.1.1] — 2026-05-16

### Fixed

- Fix EasyPanel registry deploy when `IMAGE_OWNER` is not provided by using
  `rabb1tof` as the default GHCR namespace in `docker-compose.registry.yml`.
- Fix production sign-up/sign-in token generation by explicitly passing
  `Jwt__AccessTokenExpiryMinutes` and `Jwt__RefreshTokenExpiryDays` through
  deploy compose files.
- Improve JWT configuration validation so missing or invalid token lifetime
  settings fail with a clear configuration error instead of
  `ArgumentNullException`.

### Changed

- Document JWT token lifetime environment variables in `.env.example`.

## [0.1.0] — 2026-04-27

> 🐣 **First public test release.** This is an early build intended for closed
> testing — expect rough edges, breaking changes between minor versions, and
> occasional parser hiccups when marketplaces change their HTML.

### Added

#### Core wishlist
- Add products by pasting a URL from **Ozon**, **Wildberries** or **Yandex Market** —
  name, image and current price are parsed automatically.
- Personal wishlist with custom item names, notes, filters and sorting.
- Image proxy with caching so external CDN URLs don't leak referrer info.

#### Social
- Friend requests, follows, and a public profile page (`/profile/:username`).
- Browse a friend's wishlist; reserve items so the owner doesn't see them
  marked as taken.
- Direct messages between friends in real time over **SignalR**.

#### Auth
- Email + password sign-up / sign-in via **ASP.NET Core Identity** + JWT.
- **VK OAuth2** sign-in.
- **Telegram Login Widget** sign-in.
- Multiple providers can be linked to the same account.

#### Background tasks
- **Hangfire** job updates prices on a per-user-configurable interval (default 8h).
- Stale-price detection so users see "last updated 3h ago" on each item.

#### Infrastructure
- Containerised stack: **PostgreSQL 16**, **Redis 7**, .NET 9 API, Vite/nginx frontend.
- Two compose flavours:
  - `docker-compose.dev.yml` — local development with hot reload.
  - `docker-compose.registry.yml` — production deploy that pulls prebuilt images
    from **GHCR** (`ghcr.io/rabb1tof/wishhub-{api,frontend}`).
- GitHub Actions workflow `build-and-push.yml` builds and tags both images on
  every push to `main`.
- Container `HEALTHCHECK` and `/health` endpoint for orchestrators
  (Docker, EasyPanel, etc.).

### Known limitations / caveats
- No password reset flow yet — if you lose your password, you currently need
  to re-register with another email.
- No 2FA.
- Marketplace parsers rely on Playwright + stealth tricks; aggressive bot
  protection on Ozon may occasionally fail a request and require a retry.
- Hangfire dashboard at `/hangfire` is **not** exposed through the public
  reverse proxy — administrators access it via direct container connection.
- API image is ~1.4 GB (Chromium-based scraping). Cannot be reduced further
  without rewriting parsers to use `chromium-headless-shell`.

### Deployment notes
- Repo is **public**; secrets live exclusively in `.env` / EasyPanel UI and are
  never committed.
- GHCR packages (`wishhub-api`, `wishhub-frontend`) are public — anyone can
  `docker pull` them without authentication.
- Migrations run automatically at API startup
  (`db.Database.Migrate()` in `Program.cs`).

### Internal
- New project name normalisation: everything is now under the **WishHub.\***
  namespace (was previously a mix of `WishList.*` and `WishHub.*` in some docs).
- Documentation reshuffled — see `README.md` for the current map.

[unreleased]: https://github.com/Rabb1tof/wishhub/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/Rabb1tof/wishhub/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/Rabb1tof/wishhub/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Rabb1tof/wishhub/releases/tag/v0.1.0
