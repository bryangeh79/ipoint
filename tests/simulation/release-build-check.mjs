// Read-only check after a complete workspace build. No running API required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../apps/', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
const { version } = JSON.parse(read('api/src/config/release.json'));
const api = JSON.parse(read('api/dist/config/release.json'));
assert.equal(api.version, version);
assert.match(api.buildId, /^api-[a-f0-9]{12}$/);
assert.deepEqual(Object.keys(api.webBuilds).sort(), [
  'admin',
  'member',
  'merchant',
]);

for (const [app, buildId] of Object.entries(api.webBuilds)) {
  const dir = `${app}-web/dist`;
  assert.match(buildId, new RegExp(`^${app}-[a-f0-9]{12}$`));
  assert.deepEqual(JSON.parse(read(`${dir}/build-info.json`)), {
    version,
    buildId,
  });
  // Follow the entry in this HTML, ignoring obsolete assets in the same directory.
  const entry = read(`${dir}/index.html`).match(
    /<script[^>]+src="(\/assets\/[^"]+\.js)"/,
  );
  assert.ok(entry, `Missing module for ${app}`);
  const bundle = read(dir + entry[1]);
  assert.ok(
    bundle.includes(version) && bundle.includes(buildId),
    `Mismatched ${app} bundle`,
  );
}
console.log(
  'Verified API and three client artifacts',
  api.version,
  api.buildId,
);
