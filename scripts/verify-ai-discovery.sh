#!/bin/sh
set -eu
: "${BUILD_OUTPUT_DIR:?Run through disposable_build.py}"
runtime="$BUILD_OUTPUT_DIR/runtime"
mkdir -p "$runtime"
cp -R server "$runtime/server"
ln -s "$(pwd)/node_modules" "$runtime/node_modules"
printf '%s\n' 'globalThis.fetch = async () => new Response("Offline verification", { status: 503 });' > "$runtime/offline.mjs"
./node_modules/.bin/tsc -p tsconfig.app.json --tsBuildInfoFile "$BUILD_OUTPUT_DIR/app.tsbuildinfo"
./node_modules/.bin/tsc -p tsconfig.node.json --tsBuildInfoFile "$BUILD_OUTPUT_DIR/node.tsbuildinfo"
./node_modules/.bin/eslint server/aiDiscovery.mjs scripts/test-ai-discovery.mjs server/klDevPlugin.ts src/lib/discoveryHead.ts src/lib/discoveryHead.test.ts
./node_modules/.bin/vite build --outDir "$runtime/dist" --logLevel warn
# Prove that removing production routing recreates the original missing/HTML
# response failure, then restore and exercise the final built artifact.
node --input-type=module -e 'import fs from "node:fs"; const p=process.argv[1]; fs.writeFileSync(p,fs.readFileSync(p,"utf8").replace("handleAiDiscovery(request) ??",""));' "$runtime/server/prod.mjs"
if DISCOVERY_RUNTIME="$runtime" node scripts/test-ai-discovery.mjs > "$BUILD_OUTPUT_DIR/before.log" 2>&1; then
  echo "Regression did not fail without production routing" >&2
  exit 1
fi
if ! grep -q '404 !== 200' "$BUILD_OUTPUT_DIR/before.log"; then
  cat "$BUILD_OUTPUT_DIR/before.log"
  exit 1
fi
echo "Failing-first proof: production without discovery routing returns 404 instead of 200."
cp server/prod.mjs "$runtime/server/prod.mjs"
DISCOVERY_RUNTIME="$runtime" node scripts/test-ai-discovery.mjs
NODE_OPTIONS=--no-experimental-webstorage ./node_modules/.bin/vitest run src/lib/aiDiscovery.test.ts src/lib/discoveryHead.test.ts src/lib/pageMeta.test.ts src/lib/routeMap.test.ts src/lib/litePrivacy.test.ts src/lib/litePrivacyRequest.test.ts --maxWorkers 2
