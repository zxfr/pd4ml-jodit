'use strict';
// A small ZIP writer and reader for the HTML templates: deflated or stored entries, no
// encryption, no ZIP64 - all a template of a few megabytes needs.
const zlib = require('zlib');

let table = null;
function crc32(data) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(data) >>> 0;
  }
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** entries: [{ name, data: Buffer }] -> the archive. Names are UTF-8, with forward slashes. */
function zip(entries) {
  const parts = [];
  const directory = [];
  let offset = 0;
  // one fixed time: the same template gives the same archive
  const time = 0;
  const date = ((2020 - 1980) << 9) | (1 << 5) | 1;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const stored = deflated.length >= data.length;
    const body = stored ? data : deflated;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);                 // UTF-8 names
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    directory.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const size = directory.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat(parts.concat(directory, [end]));
}

function bad(message) {
  return Object.assign(new Error('Not a readable ZIP archive: ' + message), { status: 400 });
}

/**
 * The files of an archive: [{ name, data }]. An archive from anyone: the number of entries and
 * the size they unpack to are limited, names that leave the archive are refused.
 */
function unzip(buffer, limits) {
  const maxEntries = limits && limits.maxEntries || 500;
  const maxBytes = limits && limits.maxBytes || 100 * 1024 * 1024;
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65535); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) {
    throw bad('no directory');
  }
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  if (count > maxEntries) {
    throw bad('too many files');
  }
  const entries = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== 0x02014b50) {
      throw bad('damaged directory');
    }
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const packed = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength).replace(/\\/g, '/');
    at += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) {
      continue;                                     // a folder
    }
    if (flags & 1) {
      throw bad('encrypted');
    }
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) {
      throw bad('too large (ZIP64)');
    }
    if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').includes('..')) {
      throw bad('a file name that leaves the archive');
    }
    total += size;
    if (total > maxBytes) {
      throw bad('too large when unpacked');
    }
    if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) {
      throw bad('damaged entry');
    }
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const body = buffer.subarray(start, start + packed);
    let data;
    if (method === 0) {
      data = Buffer.from(body);
    } else if (method === 8) {
      try {
        // (the size the directory names, and no more: a small entry cannot unpack to gigabytes)
        data = zlib.inflateRawSync(body, { maxOutputLength: size + 1 });
      } catch (e) {
        throw bad('damaged data');
      }
    } else {
      throw bad('a compression that is not supported');
    }
    if (data.length !== size) {
      throw bad('damaged data');
    }
    entries.push({ name, data });
  }
  return entries;
}

module.exports = { zip, unzip, crc32 };
