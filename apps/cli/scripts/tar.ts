import assert from 'node:assert/strict';

/** Regular files of a tar archive as npm writes it. Anything else, such as a link, is refused. */
export function readTar(tar: Buffer): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const text = (start: number, length: number): string =>
    tar.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
  for (let offset = 0; offset < tar.length && tar[offset] !== 0; ) {
    const size = Number.parseInt(text(offset + 124, 12).trim() || '0', 8);
    const type = text(offset + 156, 1) || '0';
    const prefix = text(offset + 345, 155);
    const name = `${prefix ? `${prefix}/` : ''}${text(offset, 100)}`;
    assert.equal(type, '0', `${name} is not a regular file`);
    assert.match(name, /^package\//);
    files.set(name.slice('package/'.length), new Uint8Array(tar.subarray(offset + 512, offset + 512 + size)));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
