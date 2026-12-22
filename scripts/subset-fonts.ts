/**
 * Rebuilds web/fonts: the letters the dashboard uses, cut out of Pretendard.
 *
 *   bun run fonts
 *
 * Needed when UI text gains a syllable the fonts lack; tests/web/fonts.test.ts notices. The
 * tools go into a temporary folder, so they are not dependencies of the project.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { uiLetters } from "./ui-letters.ts";

const FONTS = path.resolve(import.meta.dir, "../web/fonts");
const FAMILY = "Orca Worker Sans";
const WEIGHTS = { Medium: 500, SemiBold: 600 } as const;
const SOURCE = "https://cdn.jsdelivr.net/npm/pretendard@1.3.9/dist";
const TOOLS = ["subset-font@2.10.0", "fontverter@2.0.0"];

const ASCII = String.fromCharCode(...Array.from({ length: 95 }, (_, i) => 32 + i));
const letters = `${ASCII}“”‘’…·${uiLetters()}`;

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "orca-worker-fonts-"));
try {
  fs.writeFileSync(path.join(temp, "package.json"), '{"private":true}');
  const install = Bun.spawnSync(["bun", "add", "--ignore-scripts", ...TOOLS], { cwd: temp });
  if (!install.success) throw new Error(install.stderr.toString());
  const { default: subset } = await import(Bun.resolveSync("subset-font", temp));
  const { convert } = await import(Bun.resolveSync("fontverter", temp));

  for (const [style, weight] of Object.entries(WEIGHTS)) {
    const whole = await download(`web/static/woff2/Pretendard-${style}.woff2`);
    const cut: Buffer = await subset(whole, letters, {
      targetFormat: "sfnt",
      // Digits of equal width keep a countdown from jittering.
      keepFeatures: ["kern", "tnum"],
      noHinting: true,
    });
    const font: Buffer = await convert(rename(cut, style), "woff2");
    fs.writeFileSync(path.join(FONTS, `sans-${weight}.woff2`), font);
    console.log(`sans-${weight}.woff2  ${(font.length / 1024).toFixed(1)} kB`);
  }
  fs.writeFileSync(path.join(FONTS, "letters.txt"), `${letters}\n`);
  fs.writeFileSync(path.join(FONTS, "OFL.txt"), await download("LICENSE.txt"));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

async function download(file: string): Promise<Buffer> {
  const response = await fetch(`${SOURCE}/${file}`);
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** "Pretendard" is a reserved name: under the OFL a modified font must not carry it. */
function rename(font: Buffer, style: string): Buffer {
  return replaceTable(
    font,
    "name",
    nameTable({
      0: "Copyright 2021 Kil Hyung-jin. Modified: only the letters orca-worker uses.",
      1: FAMILY,
      2: style,
      4: `${FAMILY} ${style}`,
      6: `${FAMILY.replaceAll(" ", "")}-${style}`,
      13: "Licensed under the SIL Open Font License, Version 1.1.",
      14: "https://openfontlicense.org",
    }),
  );
}

/** A format 0 `name` table with Windows, Unicode, US English records. */
function nameTable(names: Readonly<Record<number, string>>): Buffer {
  const entries = Object.entries(names).map(([id, text]) => ({
    id: Number(id),
    text: Buffer.from(text, "utf16le").swap16(),
  }));
  const header = Buffer.alloc(6 + entries.length * 12);
  header.writeUInt16BE(entries.length, 2);
  header.writeUInt16BE(header.length, 4);
  let offset = 0;
  entries.forEach(({ id, text }, i) => {
    [3, 1, 0x409, id, text.length, offset].forEach((value, field) => {
      header.writeUInt16BE(value, 6 + i * 12 + field * 2);
    });
    offset += text.length;
  });
  return Buffer.concat([header, ...entries.map(({ text }) => text)]);
}

/** Rebuilds an sfnt file with one table swapped, including its checksums. */
function replaceTable(font: Buffer, tag: string, data: Buffer): Buffer {
  const count = font.readUInt16BE(4);
  const tables = Array.from({ length: count }, (_, i) => {
    const record = font.subarray(12 + i * 16, 28 + i * 16);
    const name = record.toString("latin1", 0, 4);
    const start = record.readUInt32BE(8);
    const old = font.subarray(start, start + record.readUInt32BE(12));
    return { name, data: name === tag ? data : Buffer.from(old) };
  });
  // The checksum of the whole file lives in `head` and counts as zero while it is computed.
  const head = tables.find(({ name }) => name === "head")?.data;
  head?.writeUInt32BE(0, 8);

  const directory = Buffer.concat([font.subarray(0, 12), Buffer.alloc(count * 16)]);
  let offset = directory.length;
  const bodies = tables.map((table, i) => {
    const body = Buffer.concat([table.data, Buffer.alloc(-table.data.length & 3)]);
    const record = 12 + i * 16;
    directory.write(table.name, record, "latin1");
    directory.writeUInt32BE(checksum(body), record + 4);
    directory.writeUInt32BE(offset, record + 8);
    directory.writeUInt32BE(table.data.length, record + 12);
    offset += body.length;
    return { name: table.name, body };
  });
  const total = checksum(Buffer.concat([directory, ...bodies.map(({ body }) => body)]));
  bodies.find(({ name }) => name === "head")?.body.writeUInt32BE((0xb1b0afba - total) >>> 0, 8);
  return Buffer.concat([directory, ...bodies.map(({ body }) => body)]);
}

function checksum(data: Buffer): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum = (sum + data.readUInt32BE(i)) >>> 0;
  return sum;
}
