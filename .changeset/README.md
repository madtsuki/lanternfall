# Changesets

Every player-visible change ships with a changeset: run `npm run changeset`, pick `lanternfall`,
choose patch or minor, and describe the change the way a player reads release notes. A PR that
changes nothing a player would notice adds an empty one (`npm run changeset -- --empty`).

Merged changesets collect in a "Release" pull request (`.github/workflows/version.yml`) that bumps
`package.json` and writes `CHANGELOG.md`. Merging that PR tags `vX.Y.Z`, and
`.github/workflows/release.yml` builds and publishes `ghcr.io/madtsuki/lanternfall` from the tag.
