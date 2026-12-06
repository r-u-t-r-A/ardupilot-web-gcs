/**
 * MAVLink XML -> TypeScript generator.
 *
 * Emits a data-driven codec table (wire-ordered field offsets + CRC_EXTRA) plus
 * TypeScript interfaces and enums. Field ordering and CRC_EXTRA follow pymavlink's
 * mavparse.py exactly, so frames are wire-compatible with ArduPilot.
 *
 * Usage: tsx scripts/generate.ts [root.xml]   (default: definitions/ardupilotmega.xml)
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { x25crc } from '../src/crc.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const rootXml = resolve(pkgRoot, process.argv[2] ?? 'definitions/ardupilotmega.xml');
const outDir = join(pkgRoot, 'src/generated');

const TYPE_SIZES: Record<string, number> = {
  char: 1, int8_t: 1, uint8_t: 1, uint8_t_mavlink_version: 1,
  int16_t: 2, uint16_t: 2,
  int32_t: 4, uint32_t: 4, float: 4,
  int64_t: 8, uint64_t: 8, double: 8,
};

interface Field {
  name: string;
  type: string; // base type, e.g. uint16_t (uint8_t_mavlink_version kept as-is)
  arrayLength: number; // 0 = scalar
  enumName?: string;
  units?: string;
  description: string;
  extension: boolean;
}
interface Message { id: number; name: string; description: string; fields: Field[]; file: string }
interface EnumEntry { name: string; value: bigint; description: string }
interface EnumDef { name: string; bitmask: boolean; description: string; entries: EnumEntry[] }

const messages = new Map<number, Message>();
const enums = new Map<string, EnumDef>();
const seenFiles = new Set<string>();

const attrs = (s: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
};
const text = (s: string | undefined): string =>
  (s ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
const block = (xml: string, tag: string): string | undefined => xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`))?.[1];

function parseEnumValue(v: string, prev: bigint | undefined): bigint {
  if (v === undefined) return prev === undefined ? 0n : prev + 1n;
  const pow = v.match(/^\s*2\s*\*\*\s*(\d+)\s*$/);
  if (pow) return 1n << BigInt(pow[1]);
  return BigInt(v.trim()); // handles decimal and 0x..
}

function parseFile(path: string): void {
  if (seenFiles.has(path)) return;
  seenFiles.add(path);
  const xml = readFileSync(path, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const file = path.split('/').pop()!;

  for (const m of xml.matchAll(/<include>\s*([^<\s]+)\s*<\/include>/g)) parseFile(resolve(dirname(path), m[1]));

  const enumsXml = block(xml, 'enums') ?? '';
  for (const e of enumsXml.matchAll(/<enum\b([^>]*)>([\s\S]*?)<\/enum>/g)) {
    const a = attrs(e[1]);
    let def = enums.get(a.name);
    if (!def) {
      def = { name: a.name, bitmask: a.bitmask === 'true', description: text(block(e[2], 'description')), entries: [] };
      enums.set(a.name, def);
    }
    let prev = def.entries.at(-1)?.value;
    for (const en of e[2].matchAll(/<entry\b([^>]*?)(?:\/>|>([\s\S]*?)<\/entry>)/g)) {
      const ea = attrs(en[1]);
      const value = parseEnumValue(ea.value, prev);
      prev = value;
      if (def.entries.some((x) => x.name === ea.name)) continue;
      def.entries.push({ name: ea.name, value, description: text(block(en[2] ?? '', 'description')) });
    }
  }

  const msgsXml = block(xml, 'messages') ?? '';
  for (const mm of msgsXml.matchAll(/<message\b([^>]*)>([\s\S]*?)<\/message>/g)) {
    const a = attrs(mm[1]);
    const id = Number(a.id);
    if (messages.has(id)) {
      const existing = messages.get(id)!;
      if (existing.name !== a.name) throw new Error(`msgid ${id} defined as both ${existing.name} and ${a.name}`);
      continue;
    }
    const fields: Field[] = [];
    let extension = false;
    for (const f of mm[2].matchAll(/<extensions\s*\/>|<field\b([^>]*?)(?:\/>|>([\s\S]*?)<\/field>)/g)) {
      if (f[0].startsWith('<extensions')) { extension = true; continue; }
      const fa = attrs(f[1]);
      const arr = fa.type.match(/^(\w+)\[(\d+)\]$/);
      const type = arr ? arr[1] : fa.type;
      if (!(type in TYPE_SIZES)) throw new Error(`${a.name}.${fa.name}: unknown type ${fa.type}`);
      fields.push({
        name: fa.name, type, arrayLength: arr ? Number(arr[2]) : 0,
        enumName: fa.enum, units: fa.units, description: text(f[2]), extension,
      });
    }
    messages.set(id, { id, name: a.name, description: text(block(mm[2], 'description')), fields, file });
  }
}

/** pymavlink: stable sort of base fields by type size (desc), extensions appended in XML order. */
const wireOrder = (m: Message): Field[] => [
  ...m.fields.filter((f) => !f.extension).sort((a, b) => TYPE_SIZES[b.type] - TYPE_SIZES[a.type]),
  ...m.fields.filter((f) => f.extension),
];

function crcExtra(m: Message): number {
  const enc = new TextEncoder();
  let crc = x25crc(enc.encode(m.name + ' '));
  for (const f of wireOrder(m).filter((x) => !x.extension)) {
    const t = f.type === 'uint8_t_mavlink_version' ? 'uint8_t' : f.type;
    crc = x25crc(enc.encode(t + ' '), crc);
    crc = x25crc(enc.encode(f.name + ' '), crc);
    if (f.arrayLength) crc = x25crc(Uint8Array.of(f.arrayLength), crc);
  }
  return (crc & 0xff) ^ (crc >> 8);
}

function tsType(f: Field): string {
  if (f.type === 'char') return 'string';
  const is64 = f.type === 'int64_t' || f.type === 'uint64_t';
  if (!f.arrayLength) return is64 ? 'bigint' : 'number';
  if (f.type === 'uint8_t') return 'Uint8Array';
  return is64 ? 'bigint[]' : 'number[]';
}
const jsdoc = (s: string, indent = ''): string => (s ? `${indent}/** ${s.replace(/\*\//g, '* /')} */\n` : '');

parseFile(rootXml);
mkdirSync(outDir, { recursive: true });

const sorted = [...messages.values()].sort((a, b) => a.id - b.id);
const header = `// AUTO-GENERATED by packages/mavlink/scripts/generate.ts from ${rootXml.split('/').pop()} — do not edit.\n`;

// ---- messages.ts
let out = header + `import type { MessageMeta } from '../types.ts';\n\n`;
for (const m of sorted) {
  out += jsdoc(`#${m.id} (${m.file}) ${m.description}`);
  out += `export interface ${m.name} {\n`;
  for (const f of m.fields) {
    const extra = [f.units && `[${f.units}]`, f.enumName && `enum ${f.enumName}`, f.extension && '(extension)'].filter(Boolean).join(' ');
    out += jsdoc([extra, f.description].filter(Boolean).join(' '), '  ');
    out += `  ${f.name}: ${tsType(f)};\n`;
  }
  out += `}\n\n`;
}
out += `export interface MessageMap {\n${sorted.map((m) => `  ${m.name}: ${m.name};`).join('\n')}\n}\n\n`;
out += `export type MessageName = keyof MessageMap;\n\n`;
out += `/** [name, type, offset, arrayLength] in wire order; extension fields follow baseLength. */\n`;
out += `export const MESSAGES: Record<number, MessageMeta> = {\n`;
for (const m of sorted) {
  let offset = 0;
  let baseLength = 0;
  const fields = wireOrder(m).map((f) => {
    const t = f.type === 'uint8_t_mavlink_version' ? 'uint8_t' : f.type;
    const entry = `['${f.name}','${t}',${offset},${f.arrayLength}]`;
    offset += TYPE_SIZES[f.type] * Math.max(1, f.arrayLength);
    if (!f.extension) baseLength = offset;
    return entry;
  });
  out += `  ${m.id}: { id: ${m.id}, name: '${m.name}', crcExtra: ${crcExtra(m)}, baseLength: ${baseLength}, length: ${offset}, fields: [${fields.join(',')}] },\n`;
}
out += `};\n\n`;
out += `export const MESSAGE_IDS = {\n${sorted.map((m) => `  ${m.name}: ${m.id},`).join('\n')}\n} as const satisfies Record<MessageName, number>;\n`;
writeFileSync(join(outDir, 'messages.ts'), out);

// ---- enums.ts
const SAFE = BigInt(Number.MAX_SAFE_INTEGER);
let en = header;
for (const e of [...enums.values()].sort((a, b) => a.name.localeCompare(b.name))) {
  en += jsdoc(`${e.bitmask ? '(bitmask) ' : ''}${e.description}`);
  en += `export enum ${e.name} {\n`;
  for (const x of e.entries) {
    if (x.value > SAFE) continue; // not representable as a TS enum number; never used by ArduPilot on the wire
    en += jsdoc(x.description, '  ');
    en += `  ${x.name} = ${x.value.toString()},\n`;
  }
  en += `}\n\n`;
}
writeFileSync(join(outDir, 'enums.ts'), en);

console.log(`generated ${sorted.length} messages, ${enums.size} enums from ${seenFiles.size} files`);
