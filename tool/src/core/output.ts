import fs from 'node:fs';
import path from 'node:path';

export function writeOutput(file: string, content: string): void {
  const dest = path.resolve(file);
  const parent = path.dirname(dest);
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
    throw Error(`Output parent directory does not exist: ${parent}`);
  }
  const existing = fs.lstatSync(dest, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) {
    throw Error(`Refusing to write output through a symlink: ${file}`);
  }
  fs.writeFileSync(dest, content.endsWith('\n') ? content : content + '\n', 'utf8');
}
