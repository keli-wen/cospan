import fs from 'node:fs';
import path from 'node:path';
import { syncDshClient } from '../src/hosts/install/dsh-client-sync.mjs';
import { syncRepositoryBundle } from '../src/hosts/install/installer.mjs';

const packageRoot = process.env.COSPAN_SYNC_ROOT || process.argv[2];
const dshOutputPath = packageRoot ? path.join(packageRoot, 'dsh', 'client.js') : undefined;

syncRepositoryBundle({ packageRoot });
if (dshOutputPath) {
  fs.mkdirSync(path.dirname(dshOutputPath), { recursive: true });
}
syncDshClient({ outputPath: dshOutputPath });
