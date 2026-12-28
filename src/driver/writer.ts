const SLAB = 64 * 1024;

/**
 * Builds protocol messages in a slab. `take()` hands the written bytes to the socket and
 * keeps writing after them, so bytes in flight are never overwritten.
 */
export class Writer {
  private buf = Buffer.allocUnsafeSlow(SLAB);
  private start = 0;
  private pos = 0;
  private lengthAt = 0;

  get pending(): boolean {
    return this.pos > this.start;
  }

  take(): Buffer {
    const chunk = this.buf.subarray(this.start, this.pos);
    if (this.buf.length - this.pos < 2048) {
      this.buf = Buffer.allocUnsafeSlow(SLAB);
      this.start = this.pos = 0;
    } else this.start = this.pos;
    return chunk;
  }

  private ensure(size: number): void {
    if (this.pos + size <= this.buf.length) return;
    const used = this.pos - this.start;
    const next = Buffer.allocUnsafeSlow(Math.max(SLAB, (used + size) * 2));
    this.buf.copy(next, 0, this.start, this.pos);
    this.buf = next;
    this.start = 0;
    this.pos = used;
    // `lengthAt` is relative to `start`, so it survives the move.
  }

  /** Starts a message. `type` 0 omits the type byte (startup messages). */
  begin(type: number): this {
    this.ensure(5);
    if (type) this.buf[this.pos++] = type;
    this.lengthAt = this.pos - this.start;
    this.pos += 4;
    return this;
  }

  end(): this {
    const at = this.start + this.lengthAt;
    this.putInt32(at, this.pos - at);
    return this;
  }

  private putInt32(at: number, n: number): void {
    const b = this.buf;
    b[at] = n >>> 24;
    b[at + 1] = n >>> 16;
    b[at + 2] = n >>> 8;
    b[at + 3] = n;
  }

  int16(n: number): this {
    this.ensure(2);
    this.buf[this.pos++] = n >>> 8;
    this.buf[this.pos++] = n;
    return this;
  }

  int32(n: number): this {
    this.ensure(4);
    this.putInt32(this.pos, n);
    this.pos += 4;
    return this;
  }

  byte(n: number): this {
    this.ensure(1);
    this.buf[this.pos++] = n;
    return this;
  }

  bytes(source: Uint8Array): this {
    const n = source.length;
    this.ensure(n);
    if (n < 32) for (let i = 0; i < n; i++) this.buf[this.pos + i] = source[i]!;
    else this.buf.set(source, this.pos);
    this.pos += n;
    return this;
  }

  private rawText(text: string): void {
    const n = text.length;
    this.ensure(n * 3);
    const b = this.buf;
    const from = this.pos;
    if (n < 40) {
      let i = 0;
      for (; i < n; i++) {
        const c = text.charCodeAt(i);
        if (c > 127) break;
        b[from + i] = c;
      }
      if (i === n) {
        this.pos = from + n;
        return;
      }
    }
    this.pos = from + b.write(text, from, 'utf8');
  }

  cstring(text: string): this {
    this.rawText(text);
    return this.byte(0);
  }

  /** Int32 byte length, then the bytes. */
  sizedText(text: string): this {
    this.ensure(4 + text.length * 3);
    const at = this.pos - this.start;
    this.pos += 4;
    this.rawText(text);
    this.putInt32(this.start + at, this.pos - this.start - at - 4);
    return this;
  }

  sizedBytes(source: Uint8Array): this {
    return this.int32(source.length).bytes(source);
  }
}
