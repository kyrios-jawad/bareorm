import { createHash, createHmac, pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(pbkdf2);
const hmac = (key: Buffer, data: string) => createHmac('sha256', key).update(data).digest();
const md5 = (...parts: Array<string | Buffer>) => {
  const hash = createHash('md5');
  for (const part of parts) hash.update(part);
  return hash.digest('hex');
};

export function md5Password(user: string, password: string, salt: Buffer): string {
  return `md5${md5(md5(password, user), salt)}`;
}

/** SCRAM-SHA-256 client (RFC 5802/7677), including verification of the server's proof. */
export class Scram {
  private readonly nonce = randomBytes(18).toString('base64');
  private readonly bare = `n=,r=${this.nonce}`;
  private serverSignature: Buffer | null = null;

  constructor(private readonly password: string) {}

  first(): string {
    return `n,,${this.bare}`;
  }

  async respond(challenge: string): Promise<string> {
    const attributes = parse(challenge);
    const { r: nonce, s: salt, i } = attributes;
    const iterations = Number(i);
    if (!nonce?.startsWith(this.nonce) || nonce.length === this.nonce.length || !salt) {
      throw new Error('SCRAM: invalid server challenge');
    }
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) {
      throw new Error('SCRAM: invalid iteration count');
    }
    const salted = await derive(this.password.normalize('NFKC'), Buffer.from(salt, 'base64'), iterations, 32, 'sha256');
    const clientKey = hmac(salted, 'Client Key');
    const storedKey = createHash('sha256').update(clientKey).digest();
    const final = `c=biws,r=${nonce}`;
    const message = `${this.bare},${challenge},${final}`;
    const signature = hmac(storedKey, message);
    const proof = Buffer.from(clientKey.map((byte, index) => byte ^ signature[index]!));
    this.serverSignature = hmac(hmac(salted, 'Server Key'), message);
    return `${final},p=${proof.toString('base64')}`;
  }

  verify(final: string): void {
    const given = Buffer.from(parse(final).v ?? '', 'base64');
    const expected = this.serverSignature;
    if (!expected || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new Error('SCRAM: the server could not prove it knows the password');
    }
    this.serverSignature = null;
    this.verified = true;
  }

  verified = false;
}

function parse(text: string): Record<string, string | undefined> {
  return Object.fromEntries(text.split(',').map((part) => [part[0], part.slice(2)]));
}
