import { randomBytes } from 'node:crypto';
import type { Plugin } from 'vite';
import release from '../apps/api/src/config/release.json';

/** Bind the UI label and the comparison manifest to the same Vite invocation. */
export function webBuild(app: 'member' | 'merchant' | 'admin'): Plugin {
  let metadata: string;
  return {
    name: 'ipoint-web-build',
    config(_, { command }) {
      const id = command === 'build' ? randomBytes(6).toString('hex') : 'dev';
      metadata = JSON.stringify({
        version: release.version,
        buildId: `${app}-${id}`,
      });
      return { define: { __IPOINT_BUILD__: metadata } };
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'build-info.json',
        source: metadata,
      });
    },
  };
}
