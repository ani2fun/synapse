# ──────────────────────────────────────────────────────────────────────────────
# THE PRODUCTION IMAGE — two stages, CONTENT-FREE: SYNAPSE_ROOT points at the
# git-sync sidecar's volume, so prose publishing is a `git push` to the content
# repo and the image rebuilds only when CODE changes. Runtime is TWO processes
# (start.sh): the axum server fronting the Astro SSR sidecar; either death
# kills the container. The per-page JS budget gates in CI's e2e job, which has
# the live stack this build stage does not.
#
# LAYER ORDER IS THE BUILD TIME. CI caches layers in ghcr (`:buildcache`), and a layer is reused
# only while everything above it is unchanged. So the build climbs from what changes least to what
# changes most: toolchain → third-party crates (cargo-chef) → npm packages → our own source. A
# commit that touches only our code rebuilds only our crates; a fresh `COPY . .` above the cargo
# build would rebuild all ~400 dependencies on every commit.
# ──────────────────────────────────────────────────────────────────────────────

# The EXACT version `rust-toolchain.toml` pins, and they move together. A floating `rust:1` both
# re-downloads the pinned toolchain inside every build and changes digest upstream, which
# invalidates every cached layer below it.
FROM rust:1.97.0-bookworm AS tools

# Node 22 for the Astro build (matches the dev toolchain).
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# binaryen from upstream, PINNED: Debian bookworm ships binaryen 108 (2022), which
# both MISCOMPILES modules from a current toolchain and leaves ~270 KiB gz on the
# table. CI reads the version from this line so the two can never drift.
ARG BINARYEN_VERSION=123
RUN arch="$(uname -m)" \
    && curl -fsSL "https://github.com/WebAssembly/binaryen/releases/download/version_${BINARYEN_VERSION}/binaryen-version_${BINARYEN_VERSION}-${arch}-linux.tar.gz" \
       | tar -xz -C /usr/local --strip-components=1 \
    && wasm-opt --version

WORKDIR /build
# The toolchain file installs its own targets (wasm32) and components, so the toolchain inside
# the image is the one CI and a local build use.
COPY rust-toolchain.toml ./
RUN rustup toolchain install
# wasm-bindgen is pinned to Cargo.lock's version (build-viz-wasm.sh refuses a mismatch).
RUN cargo install --locked wasm-bindgen-cli --version 0.2.126 \
    && cargo install --locked cargo-chef --version 0.1.78

# ── planner: the dependency graph alone ───────────────────────────────────────
# `recipe.json` holds the manifests and lockfile with our own source stripped out. It is the same
# file for every commit that adds no dependency, so the cook layers below stay cached.
FROM tools AS planner
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

# ── builder ───────────────────────────────────────────────────────────────────
FROM tools AS builder

# Third-party crates only, with EXACTLY the flags of the real builds below — any difference (the
# wasm `--cfg erase_components`, the profile, the target) gives a different fingerprint and cargo
# rebuilds every dependency anyway.
COPY --from=planner /build/recipe.json recipe.json
RUN cargo chef cook --release -p synapse-server --recipe-path recipe.json
RUN RUSTFLAGS="--cfg erase_components" cargo chef cook \
    --profile wasm-release --target wasm32-unknown-unknown -p viz-wasm --recipe-path recipe.json

# npm packages, keyed on the lockfile alone. `.dockerignore` excludes `**/node_modules`, so the
# `COPY . .` below does not disturb what this installs.
COPY web/package.json web/package-lock.json web/
RUN cd web && npm ci --no-audit --no-fund

COPY . .

RUN cargo build --release -p synapse-server

# The viz wasm bundle is gitignored build output the web build imports, so it comes
# first (release profile: the artifact CI's e2e budget caps). binaryen + wasm-bindgen
# are already installed above.
RUN bash dev-tools/build-viz-wasm.sh release

# The shipped version: the footer names the build the reader is actually running.
# `.dockerignore` excludes `.git`, so the arg is the only path that works here, and the
# default makes an un-argued build say so rather than lie. It sits this LOW on purpose: its value
# is the commit SHA, so every layer below it rebuilds on every build.
ARG SYNAPSE_VERSION=unknown
ENV SYNAPSE_VERSION=$SYNAPSE_VERSION

# The SSR + client build over the full `npm ci` above (the astro build needs its devDeps), then
# prune to a PROD node_modules IN PLACE. The @astrojs/node standalone server is NOT
# self-contained: its bundle externalises framework deps (preact, unified, shiki, …)
# as bare specifiers that only resolve against node_modules — VERIFIED empirically
# (entry.mjs crashes ERR_MODULE_NOT_FOUND without it). We prune-and-copy rather than
# re-`npm ci` in the runtime so that stage stays offline and the lockfile install is
# the single source of truth.
RUN cd web && npm run build && npm prune --omit=dev

# Drop the three heaviest deps (~238 MB) from the PROD node_modules that ships: monaco-editor,
# mermaid and @terrastruct/d2 are browser-only lazy islands — already bundled into dist/client's
# hashed chunks, never imported at SSR time. The standalone server's externalised imports were
# enumerated (grep of dist/server's bare specifiers) and name NONE of them; the CI lesson-page
# boot check (it exercises shiki/remark) catches a future Astro version that starts externalizing
# one, turning silent bloat into a loud ERR_MODULE_NOT_FOUND.
#
# d2 belongs in that list because the server no longer COMPILES anything: a content repo draws its
# ```d2 fences in CI (dev-tools/render-d2.mjs) and commits the SVG, and SSR only reads the file
# back out of `_media/`. The engine that would need this package runs in the reader's browser, for
# the figures nobody drew ahead of time, and that copy lives in dist/client.
RUN rm -rf web/node_modules/monaco-editor web/node_modules/mermaid web/node_modules/@terrastruct

# ──────────────────────────────────────────────────────────────────────────────

FROM debian:bookworm-slim AS runtime

# CA roots for the outbound reqwest clients (Keycloak · go-judge · Ollama), then
# Node 22 for the SSR sidecar (nodesource, same channel as the builder). curl is
# nodesource's own prerequisite. bash is already present in bookworm-slim (start.sh
# needs it for `wait -n`).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && apt-get purge -y curl && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=builder /build/target/release/synapse-server /app/synapse-server

# The Astro app: its SSR dist under /app/web, and the PROD node_modules the
# standalone server resolves its externalised imports against (see the builder note).
# node walks up from /app/web/server/entry.mjs and finds /app/web/node_modules.
COPY --from=builder /build/web/dist /app/web
COPY --from=builder /build/web/node_modules /app/web/node_modules
COPY dev-tools/start.sh /app/start.sh

# The pod runs as a NON-ROOT uid (65532, matching the deployment's runAsUser);
# a+rX makes everything world-readable/traversable and keeps execute only where it
# already was (the binary), then the entrypoint is made explicitly executable — a+rX
# would not add +x to a plain COPY'd file.
RUN chmod -R a+rX /app && chmod 0755 /app/start.sh

# The footer reads this at request time in the sidecar (the builder's copy inlines nothing —
# Vite only statically injects PUBLIC_-prefixed vars).
ARG SYNAPSE_VERSION=unknown
ENV SYNAPSE_VERSION=$SYNAPSE_VERSION

ENV SYNAPSE_ROOT=/content \
    SYNAPSE_AUTO_RELOAD=false \
    SYNAPSE_PORT=8080 \
    SYNAPSE_ASTRO_URL=http://127.0.0.1:4321

EXPOSE 8080
USER 65532:65532
CMD ["/app/start.sh"]
