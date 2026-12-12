// Removes build output of every package.
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

for (const pkg of readdirSync('packages')) {
  rmSync(join('packages', pkg, 'dist'), { recursive: true, force: true });
}
