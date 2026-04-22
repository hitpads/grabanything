// PintGet Telegram Bot
// npm install node-telegram-bot-api node-fetch cheerio
// BOT_TOKEN=xxx node bot.js

require("dotenv").config();
const TelegramBot = require("node-telegram-bot-api");
const cheerio = require("cheerio");
const fetch = (...args) => import("node-fetch").then((m) => m.default(...args));

const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) { console.error("BOT_TOKEN is not set!"); process.exit(1); }

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

// ── HTTP headers to mimic a real browser ─────────────────────────────────────
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
  "Cache-Control": "no-cache",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  Connection: "keep-alive",
};

// ── Helpers ───────────────────────────────────────────────────────────────────
const VIDEO_QUALITY = ["720p", "480p", "exp5", "exp7", "v2"];
const GIF_QUALITY   = ["originals", "736x", "564x", "474x", "236x"];

function cleanUrl(s) {
  return s
    .replace(/\\u002F/gi, "/")
    .replace(/\\\//g, "/")
    .replace(/\\\\/g, "\\")
    .replace(/\\"/g, "")
    .split("?")[0];
}

function isDirectMp4(url) {
  return !url.includes("/hls/") && !url.includes("/mc/hls") && !url.includes(".m3u8");
}

function pickBest(urls, qualityOrder) {
  return [...urls].sort((a, b) => {
    const qi = (s) => { const i = qualityOrder.findIndex((q) => s.includes(q)); return i === -1 ? 99 : i; };
    return qi(a) - qi(b);
  })[0];
}

// ── Core scraper ──────────────────────────────────────────────────────────────
async function fetchPin(url) {
  const pageRes = await fetch(url.trim(), { headers: HEADERS, redirect: "follow" });
  if (!pageRes.ok) throw new Error(`Pinterest returned HTTP ${pageRes.status}`);

  const html = await pageRes.text();
  const $ = cheerio.load(html);
  const allScript = $("script").map((_, el) => $(el).html() || "").get().join("\n");

  let videoUrl = null;
  let gifUrl   = null;

  // VIDEO — v.pinimg.com .mp4
  const videoRx1 = /https(?:\\u003A|:)(?:\\u002F|\\\/|\/){2}v(?:\d*)\.pinimg\.com[^"'\s<>\\]+\.mp4/gi;
  const vm1 = [...html.matchAll(videoRx1)].map((m) => cleanUrl(m[0]));
  if (vm1.length) videoUrl = pickBest(vm1.filter(isDirectMp4), VIDEO_QUALITY);

  if (!videoUrl) {
    const videoRx2 = /"url"\s*:\s*"(https(?:\\u003A|:)(?:\\u002F|\\\/|\/){2}v(?:\d*)\.pinimg\.com[^"]+\.mp4)"/gi;
    const vm2 = [...allScript.matchAll(videoRx2)].map((m) => cleanUrl(m[1]));
    if (vm2.length) videoUrl = pickBest(vm2.filter(isDirectMp4), VIDEO_QUALITY);
  }

  if (!videoUrl) {
    const videoRx3 = /https[^"'\s<>]+\/(?:720p|480p|exp5|exp7)[^"'\s<>]*\.mp4/gi;
    const vm3 = [...html.matchAll(videoRx3)].map((m) => cleanUrl(m[0]));
    if (vm3.length) videoUrl = pickBest(vm3, VIDEO_QUALITY);
  }

  if (!videoUrl) {
    const src = $("video source").first().attr("src") || $("video").first().attr("src");
    if (src && isDirectMp4(src)) videoUrl = src;
  }

  // GIF — i.pinimg.com .gif
  const gifRx1 = /https(?:\\u003A|:)(?:\\u002F|\\\/|\/){2}i(?:\d*)\.pinimg\.com[^"'\s<>\\]+\.gif/gi;
  const gm1 = [...html.matchAll(gifRx1)].map((m) => cleanUrl(m[0]));
  if (gm1.length) gifUrl = pickBest(gm1, GIF_QUALITY);

  if (!gifUrl) {
    const gifRx2 = /"url"\s*:\s*"(https(?:\\u003A|:)(?:\\u002F|\\\/|\/){2}i(?:\d*)\.pinimg\.com[^"]+\.gif)"/gi;
    const gm2 = [...allScript.matchAll(gifRx2)].map((m) => cleanUrl(m[1]));
    if (gm2.length) gifUrl = pickBest(gm2, GIF_QUALITY);
  }

  if (!gifUrl) {
    $("img[src*='.gif']").each((_, el) => {
      const src = $(el).attr("src") || "";
      if (src.includes("pinimg.com")) gifUrl = src;
    });
  }

  const title = $('meta[property="og:title"]').attr("content") || $("title").text() || "Pinterest";
  const finalUrl  = videoUrl || gifUrl;
  const mediaType = videoUrl ? "mp4" : gifUrl ? "gif" : null;

  if (!finalUrl) throw new Error("No video or GIF found. This may be an image-only pin.");

  console.log(`[pin] type=${mediaType} url=${finalUrl.slice(0, 80)}`);
  return { url: finalUrl, type: mediaType, title };
}

// ── Bot handlers ──────────────────────────────────────────────────────────────
bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id,
    "👋 *PintGet Bot*\n\nSend me any Pinterest pin link and I'll grab the video or GIF for you.\n\nSupports:\n• `pinterest.com/pin/...`\n• `pin.it/...` short links",
    { parse_mode: "Markdown" }
  );
});

bot.on("message", async (msg) => {
  const chatId = msg.chat.id;
  const text   = (msg.text || "").trim();

  // ignore commands and non-pinterest messages
  if (text.startsWith("/")) return;
  if (!text.includes("pinterest") && !text.includes("pin.it")) {
    return bot.sendMessage(chatId, "Send me a Pinterest pin link 👇");
  }

  const thinking = await bot.sendMessage(chatId, "⏳ Fetching...");

  try {
    const data = await fetchPin(text);

    await bot.deleteMessage(chatId, thinking.message_id);

    if (data.type === "mp4") {
      await bot.sendVideo(chatId, data.url, {
        caption: data.title,
        supports_streaming: true,
      });
    } else {
      await bot.sendAnimation(chatId, data.url, {
        caption: data.title,
      });
    }
  } catch (err) {
    console.error(err.message);
    await bot.editMessageText(`❌ ${err.message}`, {
      chat_id: chatId,
      message_id: thinking.message_id,
    });
  }
});

console.log("PintGet bot is running...");