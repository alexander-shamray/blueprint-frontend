# blueprint-frontend

The reference client for [`blueprint-backend`](https://github.com/alexander-shamray/blueprint-backend)
— an Angular / Ionic / Capacitor application that consumes the platform
rather than demonstrating a framework.

It exists to answer a question the backend cannot answer about itself: *what
does a client that takes this platform seriously actually have to do?* Anonymous
browsing, permissions as claims, idempotent commands held across a failure,
four different 409s that mean four different things, and a quote whose total
the client is forbidden to recompute.

**Phase A is the web client. Phase B adds Capacitor, native auth and the
mobile projects** — both are here. What Phase B does NOT include is a round
trip on real hardware: the Android project builds a debug APK and the native
auth strategy is unit-tested with no device attached, but nobody has signed in
on a phone yet. `docs/client-architecture.md` §15 says so and carries the
checklist for doing it.

[`docs/FEATURES.md`](docs/FEATURES.md) lists what the client does, each line
with its owner, and [`docs/TECH-STACK.md`](docs/TECH-STACK.md) what it is
built with and how it is checked.

## Running it

The client talks only to the gateway, and the gateway is in the backend
repository. Start the platform first:

```bash
git clone https://github.com/alexander-shamray/blueprint-backend.git
cd blueprint-backend
docker compose -f deploy/compose/docker-compose.yml up -d --wait
```

Then, in this repository:

```bash
npm ci
npm start
```

**Open `http://localhost:5173/`, not 4200.** The port is not a preference: it is
the origin Keycloak's realm lists in `web-app`'s `redirectUris` and
`webOrigins`, and the one the gateway allows through CORS. On any other port the
application loads and sign-in fails, because the identity provider will not
redirect back to an origin it does not know.

Sign in with either realm user:

| User | Password | Holds |
|---|---|---|
| `demo` | `demo` | `catalog:write`, `orders:write`, `orders:cancel` |
| `browser` | `browser` | nothing |

`browser` is not a degraded account — it is the point of §4.3. The Publish tab
is absent for it, and navigating to that route directly is refused with the
permission named. A hidden button and a refused route are two different facts,
and the client demonstrates both.

## What talks to what

| Piece | Where |
|---|---|
| Gateway (everything the client calls) | `http://localhost:5000` |
| Keycloak | `http://localhost:8080/realms/commerce` |
| This app | `http://localhost:5173` |

Configuration lives in `src/app/core/config/`, and every value there carries a
comment naming the backend file or realm setting that fixes it.

## Testing

```bash
npm test                                        # the unit and component suite
npm run lint
npm run build
npm run e2e                                     # Playwright, needs the stack up
```

## The native builds

```bash
npm run emulator:android                        # 10.0.2.2, for an emulator
npm run emulator:android:run                    # launches it (Linux/macOS); --no-sync, see below
npm run emulator:android:run:windows            # the same on a Windows host
(cd android && ./gradlew assembleDebug)          # or just the APK, under android/app/build/outputs

npm run build && npx cap sync ios               # generates on any OS; compiles on a Mac
```

`android/` and `ios/` are committed rather than generated, because each holds
one hand edit a generator would drop: the `blueprint://auth/callback` intent
filter in `AndroidManifest.xml` and the matching `CFBundleURLTypes` in
`Info.plist`. Those are what hand the system browser's redirect back to the
app, and without them sign-in opens, succeeds, and returns nowhere.

`emulator:android` is the one script that builds the `emulator` configuration,
and it syncs in the same line, because
the emulator's `http://10.0.2.2` addresses are refused twice over — by the
platform's cleartext policy and as mixed content on an `https://localhost`
page — and the two Capacitor keys that lift those are gated on a flag only that
script sets. `emulator:android:run` passes `--no-sync` for the same reason: a
plain `cap run` re-syncs, which would overwrite the flagged sync with a release
one and fail exactly as if the keys were never set. §15 has the mechanism.

A packaged native build is served from `https://localhost` (Android) or
`capacitor://localhost` (iOS). The gateway's CORS list admits the first and not
the second; `docs/testing.md`, *The emulator round trip*, is the procedure and
says what has and has not been observed on a device.

The e2e smoke runs against the real Compose stack and is never skipped when the
platform is missing — it fails on connection instead. The backend's own rule is
that a skip fails open, and a smoke that reports green with nothing running is
worth less than no smoke.

## Reading it

`docs/client-architecture.md` is the document to read after this one. It takes
each backend decision the client can observe, cites the file or realm setting
that forces it, and names where in this client it shows up. Its last section is
the one worth your time if you already know the backend: the assumptions this
client had to abandon, and what each cost.

Two examples of the shape of that list. The catalogue's listing is anonymous, so
Products is the landing tab and works signed out — which sounds obvious until
you notice that a client demanding a token there would be refusing to show what
the platform publishes. And a product may legally cost nothing, so a client that
tested a price for truthiness would hide a free product; this one tests for
`undefined`.

`docs/superpowers/plans/2026-09-10-blueprint-frontend.md` is the delivery
record of what was built and in what order, never edited to match the code;
`docs/client-architecture.md` §12 records where it was wrong.
