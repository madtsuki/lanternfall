#!/bin/sh
# Tag the current commit with the version from package.json (v1.2.3) and push it.
# The release workflow builds and publishes the image from that tag. Run by the "version" workflow
# after a "Release" PR merges, or by hand after `npm run release:version` on main.
#
# A tag pushed with the default GITHUB_TOKEN starts no other workflow, so when the version workflow
# has no RELEASE_TOKEN it sets DISPATCH_RELEASE=1 and this starts release.yml on the tag directly
# (workflow_dispatch is the one event GITHUB_TOKEN may trigger).
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
tag="v$version"
if git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>&1; then
  echo "tag $tag already exists; nothing to do"
  exit 0
fi
[ -z "$(git status --porcelain)" ] || { echo "working tree not clean"; exit 1; }
git tag -a "$tag" -m "Lanternfall $version"
git push origin "$tag"
echo "pushed $tag"
if [ "${DISPATCH_RELEASE:-}" = 1 ]; then
  gh workflow run release.yml --ref "$tag"
  echo "started release.yml on $tag"
fi
