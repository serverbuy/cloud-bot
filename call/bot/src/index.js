// hyka Call-Bot: phone calls over sipup in a Discord voice channel.
//   /call <nummer>  – calls out, audio runs in your voice channel
//   /auflegen       – ends the current call
//   incoming calls  – message with "Annehmen" / "Ablehnen" buttons
import {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, PermissionFlagsBits,
} from "discord.js";
import { joinVoiceChannel, entersState, VoiceConnectionStatus } from "@discordjs/voice";
import { Ari } from "./ari.js";
import { VoiceBridge } from "./bridge.js";

const env = (name, fallback) => {
  const v = process.env[name]?.trim();
  if (v) return v;
  if (fallback !== undefined) return fallback;
  console.error(`Umgebungsvariable ${name} fehlt`);
  process.exit(1);
};

const TOKEN = env("DISCORD_TOKEN");
const GUILD_ID = env("GUILD_ID");
const CALL_ROLE_ID = env("CALL_ROLE_ID");
const CALL_CHANNEL_ID = env("CALL_CHANNEL_ID");
const ARI_URL = env("ARI_URL", "http://asterisk:8088");
const ARI_PASSWORD = env("ARI_PASSWORD");
const RTP_PORT = Number(env("RTP_PORT", "40000"));
const BOT_HOST = env("BOT_HOST", "bot");
const DIAL_PREFIX = env("DIAL_PREFIX", "");
const MAX_CALL_MS = Number(env("MAX_CALL_MINUTES", "30")) * 60_000;
const RING_TIMEOUT_MS = 30_000;

const ari = new Ari({ url: ARI_URL, user: "callbot", password: ARI_PASSWORD, app: "callbot" });
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

/** The one active call (a single sipup line can only carry one at a time). */
let call = null;

// ---------- helpers ----------

const fmtDuration = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function normalizeNumber(input) {
  const cleaned = input.replace(/[\s\-()/.]/g, "");
  if (!/^\+?\d{4,16}$/.test(cleaned)) return null;
  let digits = cleaned.replace(/^\+/, "");
  if (cleaned.startsWith("00")) digits = cleaned.slice(2);
  return digits;
}

const hasCallRole = (member) => member?.roles?.cache?.has(CALL_ROLE_ID);

async function notify(content) {
  try {
    const ch = await client.channels.fetch(CALL_CHANNEL_ID);
    return await ch.send(content);
  } catch (err) {
    console.error("Konnte nicht in den Call-Channel schreiben:", err.message);
    return null;
  }
}

async function update(text) {
  if (!call) return;
  try {
    if (call.interaction) await call.interaction.editReply({ content: text, components: [] });
    else if (call.message) await call.message.edit({ content: text, components: [] });
  } catch { /* message may be gone */ }
}

// ---------- call setup / teardown ----------

/** Joins the voice channel and connects it to an Asterisk bridge. */
async function connectAudio(voiceChannel) {
  call.connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: voiceChannel.guild.id,
    adapterCreator: voiceChannel.guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: false,
  });
  await entersState(call.connection, VoiceConnectionStatus.Ready, 15_000);
  call.voiceChannelId = voiceChannel.id;

  const bridge = await ari.createBridge();
  call.bridgeId = bridge.id;
  const em = await ari.externalMedia(`${BOT_HOST}:${RTP_PORT}`);
  call.mediaChannelId = em.id;
  const host = await ari.getVar(em.id, "UNICASTRTP_LOCAL_ADDRESS");
  const port = Number(await ari.getVar(em.id, "UNICASTRTP_LOCAL_PORT"));
  await ari.addToBridge(bridge.id, em.id);

  call.voice = new VoiceBridge({ connection: call.connection, rtpPort: RTP_PORT, botUserId: client.user.id });
  await call.voice.start(host, port);
}

async function endCall(reason) {
  if (!call || call.ending) return;
  const c = call;
  c.ending = true;
  clearTimeout(c.ringTimer);
  clearTimeout(c.maxTimer);
  c.voice?.stop();
  try { c.connection?.destroy(); } catch { /* already gone */ }
  if (c.phoneChannelId) await ari.hangup(c.phoneChannelId);
  if (c.mediaChannelId) await ari.hangup(c.mediaChannelId);
  if (c.bridgeId) await ari.destroyBridge(c.bridgeId);

  const dur = c.answeredAt ? ` nach ${fmtDuration(Date.now() - c.answeredAt)}` : "";
  const who = c.direction === "out" ? `an \`+${c.number}\`` : `von \`${c.number}\``;
  await update(`📴 Anruf ${who} beendet${dur} – ${reason}`);
  if (c.answeredAt) console.log(`Anruf ${who} beendet${dur} (${reason})`);
  call = null;
}

// ---------- outgoing ----------

async function startOutgoing(interaction, raw) {
  const number = normalizeNumber(raw);
  if (!number) return interaction.reply({ content: "❌ Ungültige Nummer. Beispiel: `+4915112345678`", ephemeral: true });
  const voiceChannel = interaction.member.voice?.channel;
  if (!voiceChannel) return interaction.reply({ content: "❌ Geh zuerst in einen Voice-Channel.", ephemeral: true });
  if (call) return interaction.reply({ content: "❌ Es läuft schon ein Anruf. Erst `/auflegen`.", ephemeral: true });

  call = { direction: "out", number, interaction, startedBy: interaction.user.id };
  await interaction.reply(`📞 Wähle \`+${number}\` …`);
  try {
    await connectAudio(voiceChannel);
    const ch = await ari.originate(`PJSIP/${DIAL_PREFIX}${number}@sipup`, "out");
    call.phoneChannelId = ch.id;
    call.maxTimer = setTimeout(() => endCall("Zeitlimit erreicht"), MAX_CALL_MS);
  } catch (err) {
    console.error("Anruf fehlgeschlagen:", err.message);
    await endCall("Fehler beim Verbinden");
  }
}

// ---------- incoming ----------

async function onIncoming(channel) {
  const number = channel.caller?.number || "Unbekannt";
  if (call) { await ari.hangup(channel.id); return; } // busy
  call = { direction: "in", number, phoneChannelId: channel.id };
  await ari.ring(channel.id);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("call:accept").setLabel("Annehmen").setStyle(ButtonStyle.Success).setEmoji("📞"),
    new ButtonBuilder().setCustomId("call:decline").setLabel("Ablehnen").setStyle(ButtonStyle.Danger).setEmoji("📴"),
  );
  call.message = await notify({
    content: `<@&${CALL_ROLE_ID}> 📲 **Eingehender Anruf** von \`${number}\``,
    components: [row],
    allowedMentions: { roles: [CALL_ROLE_ID] },
  });
  call.ringTimer = setTimeout(() => endCall("nicht angenommen"), RING_TIMEOUT_MS);
}

async function acceptIncoming(interaction) {
  if (!call || call.direction !== "in" || call.answeredAt || call.accepting) {
    return interaction.reply({ content: "Dieser Anruf ist nicht mehr aktiv.", ephemeral: true });
  }
  const voiceChannel = interaction.member.voice?.channel;
  if (!voiceChannel) return interaction.reply({ content: "❌ Geh zuerst in einen Voice-Channel.", ephemeral: true });
  call.accepting = true;
  clearTimeout(call.ringTimer);
  await interaction.update({ content: `📞 ${interaction.user} nimmt den Anruf von \`${call.number}\` an …`, components: [] });
  try {
    await connectAudio(voiceChannel);
    await ari.answer(call.phoneChannelId);
    await ari.addToBridge(call.bridgeId, call.phoneChannelId);
    call.answeredAt = Date.now();
    call.maxTimer = setTimeout(() => endCall("Zeitlimit erreicht"), MAX_CALL_MS);
    await update(`🟢 Verbunden mit \`${call.number}\` in <#${voiceChannel.id}> – \`/auflegen\` zum Beenden`);
  } catch (err) {
    console.error("Annehmen fehlgeschlagen:", err.message);
    await endCall("Fehler beim Verbinden");
  }
}

// ---------- ARI events ----------

ari.on("connected", () => console.log("Mit Asterisk verbunden"));
ari.on("disconnected", () => console.log("Verbindung zu Asterisk verloren, neuer Versuch …"));

ari.on("StasisStart", async (e) => {
  const ch = e.channel;
  if (e.args?.[0] === "in") return onIncoming(ch);
  // Outgoing call was answered
  if (call && ch.id === call.phoneChannelId && call.direction === "out") {
    try {
      await ari.addToBridge(call.bridgeId, ch.id);
      call.answeredAt = Date.now();
      await update(`🟢 Verbunden mit \`+${call.number}\` – \`/auflegen\` zum Beenden`);
    } catch (err) {
      console.error(err.message);
      await endCall("Fehler beim Verbinden");
    }
  }
});

ari.on("ChannelStateChange", (e) => {
  if (call && e.channel.id === call.phoneChannelId && e.channel.state === "Ringing" && call.direction === "out") {
    update(`🔔 Es klingelt bei \`+${call.number}\` …`);
  }
});

const onGone = (e) => {
  if (!call) return;
  if (e.channel.id === call.phoneChannelId) {
    const cause = e.cause_txt && !call.answeredAt ? `nicht erreicht (${e.cause_txt})` : "aufgelegt";
    endCall(cause);
  }
};
ari.on("ChannelDestroyed", onGone);
ari.on("StasisEnd", onGone);

// ---------- Discord ----------

const commands = [
  new SlashCommandBuilder().setName("call").setDescription("Ruft eine Telefonnummer an (Ton im Voice-Channel)")
    .addStringOption((o) => o.setName("nummer").setDescription("z. B. +4915112345678").setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.Connect),
  new SlashCommandBuilder().setName("auflegen").setDescription("Beendet den aktuellen Anruf"),
].map((c) => c.toJSON());

client.once("clientReady", async () => {
  await new REST().setToken(TOKEN).put(Routes.applicationGuildCommands(client.user.id, GUILD_ID), { body: commands });
  console.log(`Eingeloggt als ${client.user.tag}, Befehle registriert`);
  ari.connect();
});

client.on("interactionCreate", async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      if (!hasCallRole(interaction.member)) {
        return interaction.reply({ content: "❌ Dafür brauchst du die Call-Rolle.", ephemeral: true });
      }
      if (interaction.commandName === "call") return startOutgoing(interaction, interaction.options.getString("nummer"));
      if (interaction.commandName === "auflegen") {
        if (!call) return interaction.reply({ content: "Es läuft kein Anruf.", ephemeral: true });
        await interaction.reply({ content: "📴 Lege auf …", ephemeral: true });
        return endCall(`aufgelegt von ${interaction.user.username}`);
      }
    }
    if (interaction.isButton() && interaction.customId.startsWith("call:")) {
      if (!hasCallRole(interaction.member)) {
        return interaction.reply({ content: "❌ Dafür brauchst du die Call-Rolle.", ephemeral: true });
      }
      if (interaction.customId === "call:accept") return acceptIncoming(interaction);
      if (interaction.customId === "call:decline") {
        await interaction.deferUpdate();
        return endCall(`abgelehnt von ${interaction.user.username}`);
      }
    }
  } catch (err) {
    console.error("Interaction-Fehler:", err);
  }
});

// Hang up when nobody is left in the voice channel.
client.on("voiceStateUpdate", (oldState) => {
  if (!call?.voiceChannelId || oldState.channelId !== call.voiceChannelId) return;
  const vc = oldState.guild.channels.cache.get(call.voiceChannelId);
  const humans = vc?.members.filter((m) => !m.user.bot).size ?? 0;
  if (humans === 0) endCall("alle haben den Voice-Channel verlassen");
});

process.on("SIGTERM", async () => { await endCall("Bot wird beendet"); process.exit(0); });

if (process.env.NODE_ENV !== "test") client.login(TOKEN);
