import { mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export async function artifact(directory, name, content) {
  await mkdir(directory, { recursive: true });
  const destination = resolve(directory, name);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, content, { flag: 'wx' }); await rename(temporary, destination); }
  finally { await rm(temporary, { force: true }); }
  return { reference: name, metadata: { localArtifact: true } };
}
