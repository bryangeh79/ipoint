import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const apps = new URL('../apps/', import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, apps), 'utf8'));
const output = 'api/dist/config/release.json';
const { version } = read('api/src/config/release.json');
const webBuilds = {};
let buildId;

if (process.argv[2] === '--link-web') {
  // Only the completed workspace build can attest to all three web artifacts.
  const api = read(output);
  if (api.version !== version || !/^api-[a-f0-9]{12}$/.test(api.buildId))
    throw new Error('API release mismatch');
  buildId = api.buildId;
  for (const app of ['member', 'merchant', 'admin']) {
    const web = read(`${app}-web/dist/build-info.json`);
    if (
      web.version !== version ||
      !new RegExp(`^${app}-[a-f0-9]{12}$`).test(web.buildId)
    )
      throw new Error(`Release mismatch for ${app}`);
    webBuilds[app] = web.buildId;
  }
} else {
  buildId = 'api-' + randomBytes(6).toString('hex');
}

writeFileSync(
  new URL(output, apps),
  JSON.stringify({ version, buildId, webBuilds }),
);
