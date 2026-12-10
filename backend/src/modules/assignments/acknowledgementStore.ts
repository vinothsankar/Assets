import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Where drawn-signature PNGs are written. The default stores them on local disk under the
 * private upload directory. The storage driver (task 9.2) can replace `ackStore.current`.
 */
export interface AckFileStore {
  driver: 'local' | 's3';
  save(png: Buffer): Promise<{ key: string }>;
  remove(key: string): Promise<void>;
}

const root = () => path.resolve(process.env.STORAGE_LOCAL_DIR ?? path.join(process.cwd(), 'storage', 'uploads'));

export const localAckStore: AckFileStore = {
  driver: 'local',
  async save(png) {
    const key = `acknowledgements/${randomUUID()}.png`;
    const file = path.join(root(), key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, png, { flag: 'wx' });
    return { key };
  },
  async remove(key) {
    await unlink(path.join(root(), key)).catch(() => undefined);
  },
};

export const ackStore: { current: AckFileStore } = { current: localAckStore };
