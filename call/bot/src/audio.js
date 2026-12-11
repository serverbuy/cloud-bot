// Audio helpers: G.711 µ-law codec, resampling and RTP framing.
// Discord speaks 48 kHz stereo 16-bit PCM in 20 ms frames (960 samples),
// the phone side speaks 8 kHz mono µ-law in 20 ms frames (160 samples).

export const DISCORD_FRAME_BYTES = 960 * 2 * 2; // 20 ms, stereo, s16le
export const PHONE_FRAME_SAMPLES = 160;          // 20 ms at 8 kHz
const RATIO = 6;                                 // 48000 / 8000

const BIAS = 0x84;
const CLIP = 32635;

export function linearToUlaw(sample) {
  let sign = (sample >> 8) & 0x80;
  if (sign) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

const ULAW_TABLE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = (((mantissa << 3) + BIAS) << exponent) - BIAS;
  ULAW_TABLE[i] = sign ? -sample : sample;
}
export const ulawToLinear = (byte) => ULAW_TABLE[byte];

/**
 * Mixes several 48 kHz stereo frames (one per speaking Discord user) into
 * one 8 kHz mono µ-law frame of 160 bytes.
 */
export function discordFramesToUlaw(frames) {
  const out = Buffer.alloc(PHONE_FRAME_SAMPLES);
  for (let i = 0; i < PHONE_FRAME_SAMPLES; i++) {
    let sum = 0;
    for (const frame of frames) {
      // Average 6 stereo input frames -> simple low-pass + decimation.
      let acc = 0;
      for (let k = 0; k < RATIO; k++) {
        const off = (i * RATIO + k) * 4;
        acc += frame.readInt16LE(off) + frame.readInt16LE(off + 2);
      }
      sum += acc / (RATIO * 2);
    }
    const s = Math.max(-32768, Math.min(32767, Math.round(sum)));
    out[i] = linearToUlaw(s);
  }
  return out;
}

/** Converts one 160-byte µ-law frame into one 48 kHz stereo frame for Discord. */
export function ulawToDiscordFrame(ulaw, state = { last: 0 }) {
  const out = Buffer.alloc(DISCORD_FRAME_BYTES);
  let prev = state.last;
  for (let i = 0; i < ulaw.length; i++) {
    const cur = ulawToLinear(ulaw[i]);
    for (let k = 0; k < RATIO; k++) {
      const s = Math.round(prev + ((cur - prev) * (k + 1)) / RATIO);
      const off = (i * RATIO + k) * 4;
      out.writeInt16LE(s, off);
      out.writeInt16LE(s, off + 2);
    }
    prev = cur;
  }
  state.last = prev;
  return out;
}

/** Builds RTP packets with payload type 0 (PCMU). */
export class RtpSender {
  constructor() {
    this.seq = Math.floor(Math.random() * 0xffff);
    this.ts = Math.floor(Math.random() * 0xffffffff);
    this.ssrc = Math.floor(Math.random() * 0xffffffff);
  }
  packet(payload) {
    const h = Buffer.alloc(12);
    h[0] = 0x80;
    h[1] = 0; // PCMU
    h.writeUInt16BE(this.seq, 2);
    h.writeUInt32BE(this.ts >>> 0, 4);
    h.writeUInt32BE(this.ssrc >>> 0, 8);
    this.seq = (this.seq + 1) & 0xffff;
    this.ts = (this.ts + payload.length) >>> 0;
    return Buffer.concat([h, payload]);
  }
}

/** Returns the payload of an RTP packet, or null if it is not usable audio. */
export function rtpPayload(msg) {
  if (msg.length < 12 || (msg[0] >> 6) !== 2) return null;
  const cc = msg[0] & 0x0f;
  let offset = 12 + cc * 4;
  if (msg[0] & 0x10) {
    if (msg.length < offset + 4) return null;
    offset += 4 + msg.readUInt16BE(offset + 2) * 4;
  }
  const pt = msg[1] & 0x7f;
  if (pt !== 0) return null; // only PCMU
  let end = msg.length;
  if (msg[0] & 0x20) end -= msg[msg.length - 1];
  return end > offset ? msg.subarray(offset, end) : null;
}
