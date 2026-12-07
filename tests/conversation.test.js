import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { italianHoliday, transferAvailability } from "../src/businessHours.js";
import { isBackchannel, inferConversationLanguage, updateConversationLanguage } from "../src/conversationPolicy.js";

test("Italian holidays, moving Easter and Rome business-hour boundaries", () => {
  for (const day of ["01-01", "01-06", "04-25", "05-01", "06-02", "08-15", "10-04", "11-01", "12-08", "12-25", "12-26"]) {
    assert.equal(transferAvailability(new Date(`2026-${day}T11:00:00+01:00`)).open, false, day);
    assert.ok(italianHoliday(new Date(`2026-${day}T11:00:00+01:00`)), day);
  }
  for (const day of ["2026-04-06", "2027-03-29", "2028-04-17"]) {
    assert.equal(italianHoliday(new Date(`${day}T12:00:00Z`)), "Lunedi dell'Angelo");
  }
  assert.equal(italianHoliday(new Date("2025-10-04T12:00:00Z")), "");
  assert.equal(transferAvailability(new Date("2026-12-07T08:59:00Z")).open, false);
  assert.equal(transferAvailability(new Date("2026-12-07T09:00:00Z")).open, true);
  assert.equal(transferAvailability(new Date("2026-12-07T17:59:00Z")).open, true);
  assert.equal(transferAvailability(new Date("2026-12-07T18:00:00Z")).open, false);
  assert.equal(transferAvailability(new Date("2026-12-07T23:30:00Z")).reason, "holiday");
});

test("Accents, dialects, uncertainty and foreign names do not switch to English", () => {
  const session = { transcript: [], language: "it" };
  for (const text of ["Ue, tenite 'na macchina?", "No, no, cerco una Smart", "No no", "No hablo italiano", "Bonjour je cherche une voiture", "Non parlo inglese"]) {
    updateConversationLanguage(session, text);
    assert.equal(inferConversationLanguage(session), "it", text);
  }
  session.transcript.push({ speaker: "Martina", text: "Would you prefer to speak English?" });
  updateConversationLanguage(session, "Yes please");
  assert.equal(inferConversationLanguage(session), "en");
  for (const text of ["Macan", "2016", "yes"]) updateConversationLanguage(session, text);
  assert.equal(inferConversationLanguage(session), "en");
  updateConversationLanguage(session, "Preferisco parlare italiano");
  assert.equal(inferConversationLanguage(session), "it");
  updateConversationLanguage(session, "Hello, do you have a Porsche available?");
  assert.equal(inferConversationLanguage(session), "en");
  assert.equal(inferConversationLanguage(), "it");
  assert.equal(isBackchannel("si, si"), true);
  assert.equal(isBackchannel("yes, okay"), true);
  assert.equal(isBackchannel("si, ma la vorrei automatica"), false);
  assert.equal(isBackchannel("diesel?"), false);
});

async function fixture({ now = "2026-12-08T11:00:00Z", eleven = true } = {}) {
  let time = Date.parse(now);
  let timerId = 0;
  const timers = new Map();
  const sockets = [];
  const dialed = [];
  const spoken = [];
  const toolArgs = [];
  const toolControl = { gate: null };
  const ttsControl = { hold: false };
  const logs = [];
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  class Socket extends EventEmitter {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() { super(); sockets.push(this); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; }
  }
  const config = {
    business: { timezone: "Europe/Rome", openHour: 10, closeHour: 19 },
    openai: {}, elevenlabs: { frameBytes: 8000 },
    twilio: { accountSid: "fake", authToken: "fake", humanTransferTo: "+393711938885" }
  };
  function twilio() { return { calls: () => ({ update: async (value) => dialed.push(value) }) }; }
  twilio.twiml = { VoiceResponse: class { dial() {} toString() { return "<Response><Dial/></Response>"; } } };
  const mocks = {
    "ws": { default: Socket }, "twilio": { default: twilio },
    "./config.js": { config }, "./logger.js": { logEvent: (...args) => logs.push(args) },
    "./agentPrompt.js": { agentInstructions: "test" },
    "./leads.js": { saveLead: () => ({}) }, "./alerts.js": { alertSeller: () => {} },
    "./whatsapp.js": { notifySeller: async () => ({}) },
    "./callNotifications.js": { submitCallSummary: async () => ({}) },
    "./inventory.js": { searchInventoryDetailed: async () => ({ results: [], totalAvailable: 0 }) },
    "./simplybook.js": { checkSimplyBookSlot: async () => ({}), createSimplyBookBooking: async () => ({}), getSimplyBookSlots: async () => [] },
    "./elevenlabs.js": {
      elevenLabsConfigured: () => eleven,
      streamElevenLabsUlaw: async (text, onChunk, { signal }) => {
        spoken.push(text);
        if (!signal.aborted) await onChunk(Buffer.alloc(8000));
        if (ttsControl.hold && !signal.aborted) {
          await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        }
        return { skipped: false };
      }
    }
  };
  const context = vm.createContext({
    console, Buffer, URL, Intl, AbortController, Date: FakeDate,
    setTimeout: (callback, delay = 0) => { timers.set(++timerId, { at: time + delay, callback }); return timerId; },
    clearTimeout: (id) => timers.delete(id),
    fetch: async () => { throw new Error("Network disabled in test"); }
  });
  const modules = new Map();
  async function load(url) {
    if (modules.has(url.href)) return modules.get(url.href);
    const module = new vm.SourceTextModule(await readFile(url, "utf8"), { context, identifier: url.href });
    modules.set(url.href, module);
    await module.link(async (specifier, parent) => {
      if (mocks[specifier]) {
        const values = mocks[specifier];
        return new vm.SyntheticModule(Object.keys(values), function () {
          for (const [key, value] of Object.entries(values)) this.setExport(key, value);
        }, { context });
      }
      return load(new URL(specifier, parent.identifier));
    });
    return module;
  }
  const toolsModule = await load(new URL("../src/tools.js", import.meta.url));
  await toolsModule.evaluate();
  const actualTools = toolsModule.namespace;
  mocks["./tools.js"] = { ...actualTools, runTool: async (name, args, ctx) => {
    toolArgs.push(args);
    if (toolControl.gate) await toolControl.gate;
    return actualTools.runTool(name, args, ctx);
  } };
  const bridgeModule = await load(new URL("../src/realtimeBridge.js", import.meta.url));
  await bridgeModule.evaluate();
  const line = new Socket();
  bridgeModule.namespace.bridgeTwilioToOpenAI(line);
  const openai = sockets.at(-1);
  async function settle() { for (let i = 0; i < 80; i++) await Promise.resolve(); }
  async function tick(ms) {
    const end = time + ms;
    for (let count = 0; count < 5000; count++) {
      const next = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      time = next[1].at;
      timers.delete(next[0]);
      next[1].callback();
      await settle();
    }
    time = end;
    await settle();
  }
  async function event(value) { openai.emit("message", JSON.stringify(value)); await settle(); }
  async function voice(ms) {
    for (let elapsed = 0; elapsed < ms; elapsed += 20) {
      line.emit("message", JSON.stringify({ event: "media", media: { payload: Buffer.alloc(160, 0x80).toString("base64") } }));
      await tick(Math.min(20, ms - elapsed));
    }
  }
  async function greeting() {
    line.emit("message", JSON.stringify({ event: "start", start: { streamSid: "MZtest", callSid: "CAtest" } }));
    openai.emit("open");
    await tick(1400);
    await event({ type: "response.created", response: { id: "greet" } });
    await event({ type: "response.output_text.delta", delta: "Expocar Italia, sono Martina." });
    await event({ type: "response.done", response: { id: "greet", status: "completed", output: [] } });
    await tick(1100);
  }
  return { tools: actualTools, openai, line, tick, voice, event, greeting, spoken, ttsControl, toolArgs, toolControl, dialed, logs };
}

test("Both transfer entry points block holidays before any dial, in either language", async () => {
  const f = await fixture();
  for (const language of ["it", "en"]) {
    const prepared = await f.tools.runTool("trasferisci_chiamata", { language }, { callSid: "CAfake" });
    const actual = await f.tools.transferActiveCall({ language, callSid: "CAfake" });
    for (const result of [prepared, actual]) {
      assert.equal(result.transferred, false);
      assert.match(result.spokenReply, language === "en" ? /public holiday/ : /festivo/);
    }
  }
  assert.equal(f.dialed.length, 0);
  const workday = await fixture({ now: "2026-12-07T11:00:00Z" });
  assert.equal((await workday.tools.runTool("trasferisci_chiamata", {}, { callSid: "CAfake" })).transferAfterResponse, true);
  await workday.tools.transferActiveCall({ callSid: "CAfake" });
  assert.equal(workday.dialed.length, 1);
});

test("Micro-assent during playback does not cancel or create a second response", async () => {
  const f = await fixture();
  await f.greeting();
  const vad = f.openai.sent.find((value) => value.type === "session.update").session.audio.input.turn_detection;
  assert.equal(vad.create_response, false);
  assert.equal(vad.interrupt_response, false);
  await f.event({ type: "response.created", response: { id: "answer" } });
  await f.event({ type: "response.output_text.delta", delta: "La Porsche richiesta e disponibile. " });
  const before = f.openai.sent.length;
  await f.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
  await f.voice(250);
  await f.tick(450);
  await f.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 700 });
  await f.event({ type: "input_audio_buffer.committed", item_id: "ack" });
  await f.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "ack", transcript: "si" });
  await f.tick(1000);
  assert.equal(f.line.sent.some((value) => value.event === "clear"), false);
  assert.equal(f.openai.sent.slice(before).some((value) => ["response.cancel", "response.create"].includes(value.type)), false);
});

test("Real interruption clears audio promptly; answer waits until customer finishes", async () => {
  const f = await fixture();
  await f.greeting();
  await f.event({ type: "response.created", response: { id: "answer" } });
  await f.event({ type: "response.output_text.delta", delta: "La Porsche richiesta e disponibile. " });
  const before = f.openai.sent.filter((value) => value.type === "response.create").length;
  await f.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 100 });
  await f.voice(650);
  assert.equal(f.line.sent.at(-1).event, "clear");
  assert.equal(f.openai.sent.at(-1).type, "response.cancel");
  await f.event({ type: "response.done", response: { id: "answer", status: "cancelled", output: [] } });
  await f.tick(2000);
  assert.equal(f.openai.sent.filter((value) => value.type === "response.create").length, before);
  await f.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 2800 });
  await f.event({ type: "input_audio_buffer.committed", item_id: "question" });
  assert.equal(f.openai.sent.filter((value) => value.type === "response.create").length, before + 1);
  const audioCount = f.line.sent.filter((value) => value.event === "media").length;
  await f.event({ type: "response.output_text.delta", delta: "Questa frase vecchia non deve ripartire. " });
  assert.equal(f.line.sent.filter((value) => value.event === "media").length, audioCount);
});

test("Short real requirement interrupts too; Italian caller is not mistaken for English", async () => {
  const f = await fixture();
  await f.greeting();
  await f.event({ type: "response.created", response: { id: "answer" } });
  await f.event({ type: "response.output_text.delta", delta: "Le elenco le vetture disponibili. " });
  await f.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
  await f.tick(250);
  await f.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 250 });
  await f.event({ type: "input_audio_buffer.committed", item_id: "fuel" });
  await f.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "fuel", transcript: "diesel?" });
  assert.equal(f.line.sent.at(-1).event, "clear");
  await f.event({ type: "response.done", response: { id: "answer", status: "cancelled", output: [] } });
  await f.event({ type: "response.output_item.done", item: { type: "function_call", name: "chiudi_chiamata", call_id: "tool1", arguments: "{}" } });
  assert.equal(f.toolArgs.at(-1).language, "it");
});

test("Tool results and wait messages do not talk over the customer; English persists", async () => {
  const f = await fixture();
  await f.greeting();
  await f.event({ type: "conversation.item.input_audio_transcription.completed", transcript: "Hello, do you have a Porsche available?" });
  await f.event({ type: "conversation.item.input_audio_transcription.completed", transcript: "Macan" });
  let release;
  f.toolControl.gate = new Promise((resolve) => { release = resolve; });
  await f.event({ type: "response.created", response: { id: "search" } });
  await f.event({ type: "response.output_item.done", item: { type: "function_call", name: "cerca_auto", call_id: "tool-search", arguments: '{"model":"Macan"}' } });
  await f.event({ type: "response.done", response: { id: "search", status: "completed", output: [] } });
  const before = f.openai.sent.filter((value) => value.type === "response.create").length;
  await f.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
  await f.voice(2300);
  assert.equal(f.spoken.length, 1, "No wait message while customer is speaking");
  release();
  await f.tick(300);
  assert.equal(f.toolArgs.at(-1).language, "en");
  assert.equal(f.openai.sent.filter((value) => value.type === "response.create").length, before);
  await f.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 2600 });
  await f.event({ type: "input_audio_buffer.committed", item_id: "extra" });
  await f.tick(150);
  assert.equal(f.openai.sent.filter((value) => value.type === "response.create").length, before + 1);
});

test("Completed sentence is not spoken twice when full output transcript arrives", async () => {
  const f = await fixture();
  await f.greeting();
  await f.event({ type: "response.created", response: { id: "stock" } });
  const text = "La Porsche richiesta e disponibile.";
  await f.event({ type: "response.output_text.delta", delta: `${text} ` });
  await f.event({ type: "response.output_item.done", item: { content: [{ text }] } });
  await f.event({ type: "response.done", response: { id: "stock", status: "completed", output: [] } });
  assert.equal(f.spoken.filter((value) => value === text).length, 1);
});

test("Caller speaking before greeting does not suppress the greeting forever", async () => {
  const f = await fixture();
  f.openai.emit("open");
  await f.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
  await f.voice(500);
  await f.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 500 });
  await f.event({ type: "input_audio_buffer.committed", item_id: "portal" });
  await f.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "portal", transcript: "AutoScout ha un cliente in linea per te" });
  await f.tick(3100);
  const responses = f.openai.sent.filter((value) => value.type === "response.create");
  assert.equal(responses.length, 1);
  assert.match(responses[0].response.instructions, /Expocar Italia, sono Martina/);
});

test("Cancelling TTS discards unsent sentences and does not resume them in the next answer", async () => {
  const f = await fixture();
  await f.greeting();
  f.ttsControl.hold = true;
  await f.event({ type: "response.created", response: { id: "old" } });
  await f.event({ type: "response.output_text.delta", delta: "La prima Porsche e disponibile in sede. " });
  await f.event({ type: "response.output_text.delta", delta: "Anche la seconda Porsche e disponibile. " });
  await f.event({ type: "response.done", response: { id: "old", status: "completed", output: [] } });
  await f.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
  await f.voice(650);
  assert.equal(f.line.sent.at(-1).event, "clear");
  await f.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 900 });
  await f.event({ type: "input_audio_buffer.committed", item_id: "automatic" });
  await f.tick(150);
  f.ttsControl.hold = false;
  await f.event({ type: "response.created", response: { id: "new" } });
  await f.event({ type: "response.output_text.delta", delta: "Le verifico solo quelle automatiche. " });
  await f.event({ type: "response.done", response: { id: "new", status: "completed", output: [] } });
  assert.equal(f.spoken.some((text) => /seconda Porsche/.test(text)), false);
  assert.equal(f.spoken.at(-1), "Le verifico solo quelle automatiche.");
});

test("Response arriving after caller resumes speaking is stopped before any audio is sent", async () => {
  const f = await fixture();
  await f.greeting();
  await f.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
  await f.event({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 500 });
  await f.event({ type: "input_audio_buffer.committed", item_id: "first" });
  await f.event({ type: "input_audio_buffer.speech_started", audio_start_ms: 600 });
  await f.event({ type: "response.created", response: { id: "late" } });
  await f.event({ type: "response.output_text.delta", delta: "Questa frase non deve essere riprodotta. " });
  assert.equal(f.spoken.length, 1);
  assert.equal(f.openai.sent.at(-1).type, "response.cancel");
});
