# syntax=docker/dockerfile:1
# Build artefact only: the tesla-rs server image copies /dist at its own build.
# Build `dist/` first (`npm ci && npm run build`).
FROM scratch
COPY dist/ /dist/
