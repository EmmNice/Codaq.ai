import { gzipSync } from "node:zlib";

/**
 * Minimal POSIX (ustar) tar writer for regular files — enough to ship project files into a
 * container, where they are unpacked with the standard `tar` tool.
 */
function header(name: string, size: number): Buffer {
  const h = Buffer.alloc(512, 0);
  const write = (str: string, offset: number, length: number) => h.write(str.slice(0, length), offset, length, "utf8");
  /** Zero-padded octal string that fills a field of `length` bytes including its NUL. */
  const octal = (n: number, length: number) => n.toString(8).padStart(length - 1, "0");

  let prefix = "";
  let base = name;
  if (Buffer.byteLength(name) > 100) {
    const i = name.lastIndexOf("/", 155);
    prefix = name.slice(0, i);
    base = name.slice(i + 1);
  }
  write(base, 0, 100);
  write(`${octal(0o644, 8)}\0`, 100, 8);
  write(`${octal(0, 8)}\0`, 108, 8);
  write(`${octal(0, 8)}\0`, 116, 8);
  write(`${octal(size, 12)}\0`, 124, 12);
  write(`${octal(Math.floor(Date.now() / 1000), 12)}\0`, 136, 12);
  write("        ", 148, 8); // checksum placeholder
  write("0", 156, 1); // regular file
  write("ustar\0", 257, 6);
  write("00", 263, 2);
  write(prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return h;
}

export function tarGz(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    parts.push(header(name, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512, 0));
  }
  parts.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(parts));
}
