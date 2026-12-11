import { test } from "node:test";
import assert from "node:assert/strict";
import {
  linearToUlaw, ulawToLinear, discordFramesToUlaw, ulawToDiscordFrame, RtpSender, rtpPayload,
  DISCORD_FRAME_BYTES, PHONE_FRAME_SAMPLES,
} from "../src/audio.js";

test("µ-law round trip stays close", () => {
  for (const s of [0, 100, -100, 1000, -5000, 20000, -32000]) {
    const back = ulawToLinear(linearToUlaw(s));
    assert.ok(Math.abs(back - s) <= Math.max(16, Math.abs(s) * 0.07), `${s} -> ${back}`);
  }
});

test("silence byte decodes to ~0", () => {
  assert.ok(Math.abs(ulawToLinear(0xff)) <= 4);
  assert.equal(linearToUlaw(0), 0xff);
});

test("Discord frame -> phone frame -> Discord frame keeps a 400 Hz tone", () => {
  const frame = Buffer.alloc(DISCORD_FRAME_BYTES);
  for (let i = 0; i < 960; i++) {
    const v = Math.round(8000 * Math.sin((2 * Math.PI * 400 * i) / 48000));
    frame.writeInt16LE(v, i * 4); frame.writeInt16LE(v, i * 4 + 2);
  }
  const ulaw = discordFramesToUlaw([frame]);
  assert.equal(ulaw.length, PHONE_FRAME_SAMPLES);
  const back = ulawToDiscordFrame(ulaw);
  assert.equal(back.length, DISCORD_FRAME_BYTES);
  let err = 0, energy = 0;
  for (let i = 60; i < 960; i++) {
    const a = frame.readInt16LE(i * 4), b = back.readInt16LE(i * 4);
    err += (a - b) ** 2; energy += a * a;
  }
  assert.ok(err / energy < 0.2, `relative error ${err / energy}`);
});

test("RTP packet round trip", () => {
  const tx = new RtpSender();
  const payload = Buffer.alloc(160, 0x55);
  const p1 = tx.packet(payload), p2 = tx.packet(payload);
  assert.deepEqual(rtpPayload(p1), payload);
  assert.equal((p2.readUInt16BE(2) - p1.readUInt16BE(2)) & 0xffff, 1);
  assert.equal((p2.readUInt32BE(4) - p1.readUInt32BE(4)) >>> 0, 160);
  const wrongPt = Buffer.from(p1); wrongPt[1] = 8;
  assert.equal(rtpPayload(wrongPt), null);
});
