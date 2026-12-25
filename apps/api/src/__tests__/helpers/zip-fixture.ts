import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Buffer | string;
  /** Default: stored (0). Any other value than 8 only labels the entry. */
  method?: number;
  /** `data` is already a deflate stream. */
  rawDeflate?: boolean;
  /** Lies about the uncompressed size. */
  declaredSize?: number;
  encrypted?: boolean;
  /** The central directory shows this name, stored; the local header keeps `name` and `method`. */
  centralName?: string;
  /** Central record beyond the count in the end record; must be the last entry. */
  uncounted?: boolean;
}

/** Minimal, dependency-free ZIP writer for tests; can also produce broken archives. */
export function buildZip(entries: readonly ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const method = entry.method ?? 0;
    const stored = method === 8 && entry.rawDeflate !== true ? deflateRawSync(data) : data;
    const size = entry.declaredSize ?? data.length;
    const flags = 0x0800 | (entry.encrypted === true ? 1 : 0); // UTF-8 names
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 10); // time/date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, stored);

    const lies = entry.centralName !== undefined;
    const centralName = Buffer.from(entry.centralName ?? entry.name, 'utf8');
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(lies ? 0 : method, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(lies ? stored.length : size, 24);
    central.writeUInt16LE(centralName.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, centralName);
    offset += 30 + name.length + stored.length;
  }
  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const count = entries.filter((e) => e.uncounted !== true).length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
