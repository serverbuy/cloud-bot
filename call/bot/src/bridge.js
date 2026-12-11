// Streams audio between a Discord voice connection and an RTP socket
// that Asterisk's externalMedia channel talks to.
import dgram from "node:dgram";
import { PassThrough } from "node:stream";
import prism from "prism-media";
import {
  createAudioPlayer, createAudioResource, StreamType, EndBehaviorType, NoSubscriberBehavior,
} from "@discordjs/voice";
import {
  DISCORD_FRAME_BYTES, PHONE_FRAME_SAMPLES, discordFramesToUlaw, ulawToDiscordFrame, RtpSender, rtpPayload,
} from "./audio.js";

const MAX_QUEUE = 10; // 200 ms of buffering per direction

export class VoiceBridge {
  constructor({ connection, rtpPort, botUserId, log = console }) {
    this.connection = connection;
    this.rtpPort = rtpPort;
    this.botUserId = botUserId;
    this.log = log;
    this.userBuffers = new Map(); // userId -> Buffer (48k stereo PCM)
    this.decoders = new Map();
    this.phoneQueue = [];
    this.rtp = new RtpSender();
    this.upsampleState = { last: 0 };
    this.remote = null;
  }

  async start(remoteHost, remotePort) {
    this.remote = { host: remoteHost, port: remotePort };

    // Phone -> Discord
    this.socket = dgram.createSocket("udp4");
    this.socket.on("message", (msg) => {
      const payload = rtpPayload(msg);
      if (!payload) return;
      for (let i = 0; i + PHONE_FRAME_SAMPLES <= payload.length; i += PHONE_FRAME_SAMPLES) {
        this.phoneQueue.push(payload.subarray(i, i + PHONE_FRAME_SAMPLES));
      }
      while (this.phoneQueue.length > MAX_QUEUE) this.phoneQueue.shift();
    });
    await new Promise((resolve, reject) => {
      this.socket.once("error", reject);
      this.socket.bind(this.rtpPort, resolve);
    });

    this.output = new PassThrough({ highWaterMark: DISCORD_FRAME_BYTES * MAX_QUEUE });
    this.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
    this.player.play(createAudioResource(this.output, { inputType: StreamType.Raw }));
    this.subscription = this.connection.subscribe(this.player);

    // Discord -> phone
    this.onSpeaking = (userId) => this.listen(userId);
    this.connection.receiver.speaking.on("start", this.onSpeaking);

    this.startTicker();
  }

  listen(userId) {
    if (userId === this.botUserId || this.decoders.has(userId)) return;
    const opus = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 200 },
    });
    const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
    this.decoders.set(userId, decoder);
    opus.pipe(decoder);
    decoder.on("data", (pcm) => {
      const prev = this.userBuffers.get(userId) ?? Buffer.alloc(0);
      let next = Buffer.concat([prev, pcm]);
      const max = DISCORD_FRAME_BYTES * MAX_QUEUE;
      if (next.length > max) next = next.subarray(next.length - max);
      this.userBuffers.set(userId, next);
    });
    const done = () => { this.decoders.delete(userId); };
    opus.once("end", done);
    opus.once("error", done);
    decoder.once("error", done);
  }

  startTicker() {
    const start = performance.now();
    let n = 0;
    const tick = () => {
      if (this.stopped) return;
      this.step();
      n++;
      const delay = Math.max(0, start + n * 20 - performance.now());
      this.timer = setTimeout(tick, delay);
    };
    this.timer = setTimeout(tick, 20);
  }

  step() {
    // Discord -> phone: take one 20 ms frame from each speaking user and mix.
    const frames = [];
    for (const [userId, buf] of this.userBuffers) {
      if (buf.length >= DISCORD_FRAME_BYTES) {
        frames.push(buf.subarray(0, DISCORD_FRAME_BYTES));
        this.userBuffers.set(userId, buf.subarray(DISCORD_FRAME_BYTES));
      }
    }
    const ulaw = frames.length ? discordFramesToUlaw(frames) : Buffer.alloc(PHONE_FRAME_SAMPLES, 0xff); // 0xff = silence
    this.socket.send(this.rtp.packet(ulaw), this.remote.port, this.remote.host);

    // Phone -> Discord: one frame per tick, silence if nothing arrived.
    const phone = this.phoneQueue.shift() ?? Buffer.alloc(PHONE_FRAME_SAMPLES, 0xff);
    if (this.output.writableLength < DISCORD_FRAME_BYTES * MAX_QUEUE) {
      this.output.write(ulawToDiscordFrame(phone, this.upsampleState));
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.connection.receiver.speaking.off("start", this.onSpeaking);
    for (const d of this.decoders.values()) d.destroy();
    this.decoders.clear();
    this.subscription?.unsubscribe();
    this.player?.stop(true);
    this.output?.end();
    try { this.socket?.close(); } catch { /* already closed */ }
  }
}
