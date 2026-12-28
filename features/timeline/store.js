import fs from 'fs/promises';
import path from 'path';
import { DATA_DIR } from '../../lib/paths.js';

let loading = null;

/** Data access only: data/timeline.json, written by scripts/sync-timeline.mjs. Read once per process. */
export function loadTimeline() {
   loading ??= fs.readFile(path.join(DATA_DIR, 'timeline.json'), 'utf8')
      .then(JSON.parse)
      .catch((err) => { loading = null; throw err; });
   return loading;
}
