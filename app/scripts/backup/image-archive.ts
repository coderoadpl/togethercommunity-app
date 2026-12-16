import { posix } from 'node:path';

export interface ImageFile {
  path: string;
  mode: number;
  uid: number;
  gid: number;
  type: 'file' | 'directory' | 'symlink' | 'hardlink';
  link: string;
  data: Buffer;
}

function archivePath(value: string): string {
  const path = value.replace(/^\.\//u, '').replace(/\/$/u, '');
  if (path === '' || path === '.') return '';
  if (path.startsWith('/') || path.split('/').includes('..') || posix.normalize(path) !== path) {
    throw new Error('Unsafe image archive path');
  }
  return path;
}

function octal(header: Buffer, offset: number, length: number): number {
  const value = header.subarray(offset, offset + length).toString('utf8').replace(/\0.*$/su, '').trim();
  if (!/^[0-7]*$/u.test(value)) throw new Error('Unsupported image archive number');
  const number = Number.parseInt(value || '0', 8);
  if (!Number.isSafeInteger(number)) throw new Error('Invalid image archive number');
  return number;
}

function paxRecords(data: Buffer): Record<string, string> {
  const records: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(32, offset);
    const length = Number(data.subarray(offset, space).toString());
    if (space < offset || !Number.isSafeInteger(length) || length <= space - offset + 1 || offset + length > data.length) {
      throw new Error('Invalid image archive PAX record');
    }
    const record = data.subarray(space + 1, offset + length).toString();
    const equals = record.indexOf('=');
    if (equals < 1 || !record.endsWith('\n')) throw new Error('Invalid image archive PAX value');
    records[record.slice(0, equals)] = record.slice(equals + 1, -1);
    offset += length;
  }
  return records;
}

export function readImageArchive(archive: Buffer): Map<string, ImageFile> {
  const files = new Map<string, ImageFile>();
  let extended: Record<string, string> = {};
  let offset = 0;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) return files;
    const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (checksum !== octal(header, 148, 8)) throw new Error('Invalid image archive checksum');
    const text = (start: number, length: number) => header.subarray(start, start + length).toString().replace(/\0.*$/su, '');
    const size = octal(header, 124, 12);
    const end = offset + 512 + size;
    if (end > archive.length) throw new Error('Truncated image archive');
    const data = archive.subarray(offset + 512, end);
    offset += 512 + Math.ceil(size / 512) * 512;
    const type = text(156, 1);
    if (type === 'x') {
      extended = paxRecords(data);
      continue;
    }
    if (type === 'g') throw new Error('Unsupported global image archive PAX header');
    if (extended['size'] !== undefined && Number(extended['size']) !== size) throw new Error('Unsupported image archive PAX size');
    const prefix = text(345, 155);
    const path = archivePath(extended['path'] ?? `${prefix === '' ? '' : `${prefix}/`}${text(0, 100)}`);
    const link = extended['linkpath'] ?? text(157, 100);
    extended = {};
    const kind = type === '' || type === '0' ? 'file' : type === '5' ? 'directory'
      : type === '2' ? 'symlink' : type === '1' ? 'hardlink' : undefined;
    if (kind === undefined) throw new Error('Unsupported image archive entry');
    if (path === '') continue;
    if (files.has(path)) throw new Error('Duplicate image archive path');
    files.set(path, { path, mode: octal(header, 100, 8), uid: octal(header, 108, 8), gid: octal(header, 116, 8), type: kind, link, data });
  }
  throw new Error('Unterminated image archive');
}

export function imageFile(files: Map<string, ImageFile>, path: string, depth = 0): ImageFile {
  if (depth > 32) throw new Error('Cyclic image archive link');
  const parts = archivePath(path).split('/');
  for (let index = 0; index < parts.length; index += 1) {
    const prefix = parts.slice(0, index + 1).join('/');
    const entry = files.get(prefix);
    if (entry?.type === 'symlink' || entry?.type === 'hardlink') {
      const target = entry.type === 'hardlink' || entry.link.startsWith('/') ? entry.link.replace(/^\//u, '')
        : posix.join(posix.dirname(prefix), entry.link);
      return imageFile(files, archivePath(posix.join(target, ...parts.slice(index + 1))), depth + 1);
    }
  }
  const file = files.get(path);
  if (file === undefined) throw new Error(`Missing image file: ${path}`);
  return file;
}
