import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

/** Human-typable code without ambiguous characters (no 0/O, 1/I). */
export function humanCode(length = 8): string {
  const out: string[] = []
  const bytes = randomBytes(length * 2)
  for (let i = 0; out.length < length && i < bytes.length; i++) {
    const byte = bytes[i]!
    if (byte < 256 - (256 % CODE_ALPHABET.length)) out.push(CODE_ALPHABET[byte % CODE_ALPHABET.length]!)
  }
  while (out.length < length) out.push(CODE_ALPHABET[randomBytes(1)[0]! % CODE_ALPHABET.length]!)
  return out.join('')
}

export class Secrets {
  private readonly audioKey: Buffer

  constructor(
    private readonly pepper: string,
    private readonly sessionSecret: string,
  ) {
    this.audioKey = Buffer.from(hkdfSync('sha256', sessionSecret, pepper, 'floorline-audio-v1', 32))
  }

  hash(token: string): string {
    return createHmac('sha256', this.pepper).update(token).digest('base64url')
  }

  equals(token: string, storedHash: string): boolean {
    const a = Buffer.from(this.hash(token))
    const b = Buffer.from(storedHash)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  sign(payload: string): string {
    return createHmac('sha256', this.sessionSecret).update(payload).digest('base64url')
  }

  verifySignature(payload: string, signature: string): boolean {
    const expected = Buffer.from(this.sign(payload))
    const actual = Buffer.from(signature)
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  }

  encrypt(plain: Buffer): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.audioKey, iv)
    const body = Buffer.concat([cipher.update(plain), cipher.final()])
    return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64url')).join('.')
  }

  decrypt(sealed: string): Buffer {
    const [iv, tag, body] = sealed.split('.').map((part) => Buffer.from(part, 'base64url'))
    if (!iv || !tag || !body) throw new Error('sealed payload malformed')
    const decipher = createDecipheriv('aes-256-gcm', this.audioKey, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(body), decipher.final()])
  }
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('base64url')
}
