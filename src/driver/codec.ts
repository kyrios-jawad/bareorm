/** Reads one non-null value of `n` bytes at `p`. */
type Decoder = (b: Buffer, p: number, n: number) => unknown;
export type RowDecoder = (b: Buffer, p: number) => Record<string, unknown>;

export interface Column {
  name: string;
  oid: number;
}

export interface TypeOptions {
  /** How `int8`/`bigserial` columns are returned. Default `string`, like `pg`; `number` loses precision past 2^53. */
  bigint?: 'string' | 'number' | 'bigint';
  /** How `numeric` columns are returned. Default `string`, like `pg`. */
  numeric?: 'string' | 'number';
  /** Custom parsers by type OID. Each receives the PostgreSQL text form. */
  parsers?: Record<number, (text: string) => unknown>;
}

const BOOL = 16, BYTEA = 17, INT8 = 20, INT2 = 21, INT4 = 23, OID = 26, JSON_ = 114;
const FLOAT4 = 700, FLOAT8 = 701, DATE = 1082, TIMESTAMP = 1114, TIMESTAMPTZ = 1184, NUMERIC = 1700, JSONB = 3802;
const TEXT = 25, VARCHAR = 1043, BPCHAR = 1042;

/** Element OID → array OID for built-in types. */
export const ARRAY_OF: Readonly<Record<number, number>> = {
  [BOOL]: 1000, [BYTEA]: 1001, [INT8]: 1016, [INT2]: 1005, [INT4]: 1007, [OID]: 1028, [JSON_]: 199,
  [FLOAT4]: 1021, [FLOAT8]: 1022, [DATE]: 1182, [TIMESTAMP]: 1115, [TIMESTAMPTZ]: 1185, [NUMERIC]: 1231,
  [JSONB]: 3807, [TEXT]: 1009, [VARCHAR]: 1015, [BPCHAR]: 1014, 2950: 2951, 1083: 1183, 1186: 1187,
  869: 1041, 650: 651, 1266: 1270, 829: 1040,
};
const ELEMENT_OF = new Map(Object.entries(ARRAY_OF).map(([element, array]) => [array, Number(element)]));

const isJson = (oid: number) => oid === JSON_ || oid === JSONB;
const isText = (oid: number) => oid === TEXT || oid === VARCHAR || oid === BPCHAR;

// ---- decoding ----------------------------------------------------------------------------

interface NativeSlices {
  latin1Slice(start: number, end: number): string;
  utf8Slice(start: number, end: number): string;
}
const latin1 = (b: Buffer, p: number, n: number) => (b as unknown as NativeSlices).latin1Slice(p, p + n);
const utf8 = (b: Buffer, p: number, n: number) => (b as unknown as NativeSlices).utf8Slice(p, p + n);

const int32 = (b: Buffer, p: number) => (b[p]! << 24) | (b[p + 1]! << 16) | (b[p + 2]! << 8) | b[p + 3]!;

const PG_EPOCH_MS = 946_684_800_000;

/** Milliseconds since 1970 for a binary timestamp, or ±Infinity. */
function timestampMs(b: Buffer, p: number): number {
  const hi = int32(b, p);
  // Doubles hold every microsecond for roughly 1716–2284; outside that, stay exact.
  if (hi > 2_000_000 || hi < -2_000_000) {
    const micros = b.readBigInt64BE(p);
    if (micros === 0x7fffffffffffffffn) return Infinity;
    if (micros === -0x8000000000000000n) return -Infinity;
    const ms = micros / 1000n;
    return Number(micros % 1000n < 0n ? ms - 1n : ms) + PG_EPOCH_MS;
  }
  return Math.floor((hi * 4294967296 + (int32(b, p + 4) >>> 0)) / 1000) + PG_EPOCH_MS;
}

/** A zoneless timestamp means local time, as in `pg`. */
function localDate(utcMs: number): Date | number {
  if (utcMs === Infinity || utcMs === -Infinity) return utcMs;
  const u = new Date(utcMs);
  const date = new Date(
    u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate(),
    u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds(), u.getUTCMilliseconds(),
  );
  const year = u.getUTCFullYear();
  if (year >= 0 && year < 100) date.setFullYear(year);
  return date;
}

function parseTimestamp(text: string, zoned: boolean): Date | number | null {
  if (text === 'infinity') return Infinity;
  if (text === '-infinity') return -Infinity;
  const m = /^(\d{1,})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d):(\d\d)(?:\.(\d{1,6}))?)?(?:([+-])(\d\d)(?::?(\d\d))?(?::?(\d\d))?)?( BC)?$/.exec(text);
  if (!m) return null;
  const year = m[12] ? 1 - Number(m[1]) : Number(m[1]);
  const utc = new Date(0);
  utc.setUTCFullYear(year, Number(m[2]) - 1, Number(m[3]));
  utc.setUTCHours(Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), Number((m[7] ?? '').padEnd(3, '0').slice(0, 3)));
  if (!zoned) return localDate(utc.getTime());
  const offset = (Number(m[9] ?? 0) * 3600 + Number(m[10] ?? 0) * 60 + Number(m[11] ?? 0)) * 1000;
  return new Date(utc.getTime() - (m[8] === '-' ? -offset : offset));
}

function parseBytea(text: string): Buffer {
  if (text.startsWith('\\x')) return Buffer.from(text.slice(2), 'hex');
  return Buffer.from(text.replace(/\\(\\|[0-7]{3})/g, (_, e: string) => (e === '\\' ? '\\' : String.fromCharCode(parseInt(e, 8)))), 'latin1');
}

/** Parses `{a,"b c",NULL,{…}}`. */
export function parseArray(text: string, element: (text: string) => unknown): unknown[] {
  let i = text.indexOf('{');
  const read = (): unknown[] => {
    const out: unknown[] = [];
    i++;
    while (i < text.length) {
      const c = text[i];
      if (c === '}') {
        i++;
        return out;
      }
      if (c === ',') i++;
      else if (c === '{') out.push(read());
      else if (c === '"') {
        let value = '';
        i++;
        while (text[i] !== '"') {
          if (text[i] === '\\') i++;
          value += text[i++];
        }
        i++;
        out.push(element(value));
      } else {
        const start = i;
        while (text[i] !== ',' && text[i] !== '}') i++;
        const value = text.slice(start, i);
        out.push(value === 'NULL' ? null : element(value));
      }
    }
    return out;
  };
  return i < 0 ? [] : read();
}

/** Types whose binary form decodes faster than text, with identical results. */
const BINARY: Record<number, Decoder> = {
  [BOOL]: (b, p) => b[p] !== 0,
  [INT2]: (b, p) => ((b[p]! << 24) >> 16) | b[p + 1]!,
  [INT4]: int32,
  [OID]: (b, p) => int32(b, p) >>> 0,
  [FLOAT8]: (b, p) => b.readDoubleBE(p),
  [TIMESTAMPTZ]: (b, p) => {
    const ms = timestampMs(b, p);
    return ms === Infinity || ms === -Infinity ? ms : new Date(ms);
  },
  [TIMESTAMP]: (b, p) => localDate(timestampMs(b, p)),
  [DATE]: (b, p) => {
    const days = int32(b, p);
    if (days === 0x7fffffff) return Infinity;
    if (days === -0x80000000) return -Infinity;
    return localDate(days * 86_400_000 + PG_EPOCH_MS);
  },
  // The read buffer is reused, so bytes that outlive the callback must be copied.
  [BYTEA]: (b, p, n) => Buffer.from(b.subarray(p, p + n)),
};

/** Turns wire values into JavaScript values and back. One per pool. */
export class Codec {
  private readonly rowDecoders = new Map<string, RowDecoder>();
  private readonly text = new Map<number, (text: string) => unknown>();
  private readonly custom: Record<number, (text: string) => unknown>;

  constructor(options: TypeOptions = {}) {
    const custom: Record<number, (text: string) => unknown> = {};
    if (options.bigint === 'number') custom[INT8] = Number;
    if (options.bigint === 'bigint') custom[INT8] = BigInt;
    if (options.numeric === 'number') custom[NUMERIC] = Number;
    this.custom = Object.assign(custom, options.parsers);

    const text = this.text;
    for (const oid of [INT2, INT4, OID, FLOAT4, FLOAT8]) text.set(oid, Number);
    text.set(BOOL, (t) => t === 't');
    text.set(BYTEA, parseBytea);
    text.set(JSON_, JSON.parse);
    text.set(JSONB, JSON.parse);
    text.set(TIMESTAMPTZ, (t) => parseTimestamp(t, true));
    text.set(TIMESTAMP, (t) => parseTimestamp(t, false));
    text.set(DATE, (t) => parseTimestamp(t, false));
    for (const [oid, parse] of Object.entries(this.custom)) text.set(Number(oid), parse);
    for (const [array, element] of ELEMENT_OF) {
      if (text.has(array)) continue;
      const parse = text.get(element) ?? ((t: string) => t);
      text.set(array, (t) => parseArray(t, parse));
    }
  }

  isBinary(oid: number): boolean {
    return BINARY[oid] !== undefined && this.custom[oid] === undefined;
  }

  private decoder(oid: number, binary: boolean): Decoder {
    if (binary && this.isBinary(oid)) return BINARY[oid]!;
    const parse = this.text.get(oid);
    if (parse) return (b, p, n) => parse(utf8(b, p, n));
    // Always ASCII on the wire, so skip UTF-8 validation.
    if (oid === INT8 || oid === NUMERIC || oid === 2950) return latin1;
    return utf8;
  }

  /** A decoder specialised to these columns, so every row is built with one hidden class. */
  rowDecoder(columns: readonly Column[], binary: boolean): RowDecoder {
    let key = binary ? 'b' : 't';
    for (const { name, oid } of columns) key += `${oid}:${name.length}:${name}`;
    let decode = this.rowDecoders.get(key);
    if (!decode) {
      if (this.rowDecoders.size >= 2000) this.rowDecoders.clear();
      decode = compileRow(columns.map((c) => c.name), columns.map((c) => this.decoder(c.oid, binary)));
      this.rowDecoders.set(key, decode);
    }
    return decode;
  }
}

function compileRow(names: string[], decoders: Decoder[]): RowDecoder {
  const last = new Map(names.map((name, i) => [name, i]));
  try {
    let body = 'let n';
    names.forEach((_, i) => (body += `,v${i}=null`));
    body += ';\n';
    names.forEach((_, i) => {
      body += `n=(b[p]<<24)|(b[p+1]<<16)|(b[p+2]<<8)|b[p+3];p+=4;if(n>=0){v${i}=d[${i}](b,p,n);p+=n}\n`;
    });
    // Names are JSON-quoted and computed, so no column name can become code or set a prototype.
    body += `return {${[...last].map(([name, i]) => `[${JSON.stringify(name)}]:v${i}`).join(',')}}`;
    body = body.replace(/d\[(\d+)\]\(/g, 'd$1(');
    const make = new Function(...decoders.map((_, i) => `d${i}`), `return function(b,p){${body}}`);
    return make(...decoders) as RowDecoder;
  } catch (error) {
    if (!(error instanceof EvalError)) throw error;
    // Code generation is disabled in this process (--disallow-code-generation-from-strings).
    return (b, p) => {
      const row: Record<string, unknown> = {};
      for (let i = 0; i < names.length; i++) {
        const n = int32(b, p);
        p += 4;
        row[names[i]!] = n < 0 ? null : decoders[i]!(b, p, n);
        if (n > 0) p += n;
      }
      return row;
    };
  }
}

// ---- encoding ----------------------------------------------------------------------------

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** Local time with offset: correct for `timestamptz`, `timestamp` and `date` alike. */
export function dateText(date: Date): string {
  if (Number.isNaN(date.getTime())) throw new Error('Invalid Date cannot be sent to the database');
  const offset = -date.getTimezoneOffset();
  const year = date.getFullYear();
  const abs = Math.abs(offset);
  return (
    `${pad(year < 1 ? 1 - year : year, 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}` +
    `${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(Math.floor(abs % 60))}${year < 1 ? ' BC' : ''}`
  );
}

const quoteElement = (text: string) =>
  `"${/["\\]/.test(text) ? text.replace(/["\\]/g, '\\$&') : text}"`;

/** PostgreSQL array literal. `elementOid` decides whether nested arrays are JSON or further dimensions. */
export function arrayText(values: readonly unknown[], elementOid: number): string {
  const jsonLike = isJson(elementOid) || isText(elementOid);
  let out = '{';
  for (let i = 0; i < values.length; i++) {
    if (i) out += ',';
    const v = values[i];
    if (v == null) out += 'NULL';
    else if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') out += String(v);
    else if (typeof v === 'string') out += quoteElement(v);
    else if (Array.isArray(v) && !jsonLike) out += arrayText(v, elementOid);
    else if (v instanceof Date) out += `"${dateText(v)}"`;
    else if (v instanceof Uint8Array) out += `"\\\\x${Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex')}"`;
    else out += quoteElement(JSON.stringify(v));
  }
  return out + '}';
}

/** Text form of one bound value. Bytes are handled by the writer; null never gets here. */
export function paramText(value: unknown, oid: number): string {
  switch (typeof value) {
    case 'string':
      return value;
    case 'object':
      if (value instanceof Date) return dateText(value);
      if (Array.isArray(value)) {
        return isJson(oid) || isText(oid) ? JSON.stringify(value) : arrayText(value, ELEMENT_OF.get(oid) ?? 0);
      }
      return JSON.stringify(value);
    default:
      return String(value);
  }
}
