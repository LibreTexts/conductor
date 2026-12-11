import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type OpenAI from "openai";
import { resolveAgentVoice, synthesizeAgentSpeech, type SpeechConnection } from "./agentSpeech.js";

class FakeRealtime extends EventEmitter {
  sent: any[] = [];
  closed = false;
  terminated = false;
  socket = Object.assign(new EventEmitter(), { terminate: () => { this.terminated = true; } });
  send(event: any) { this.sent.push(event); }
  close() { this.closed = true; }
  start() {
    this.emit("session.created");
    this.emit("session.updated");
  }
  audio(bytes = Buffer.from([1, 2, 3, 4])) {
    this.emit("response.output_audio.delta", { delta: bytes.toString("base64") });
  }
  done(status = "completed", usage?: any) {
    this.emit("response.done", { response: { status, ...(usage ? { usage } : {}) } });
  }
}
function request(extra: { signal?: AbortSignal; timeoutMs?: number; onUsage?: (usage: any) => void } = {}) {
  const connection = new FakeRealtime();
  const result = synthesizeAgentSpeech({} as OpenAI, {
    text: "Welcome to LibreTexts.", voice: "nova", ...extra,
  }, () => connection as unknown as SpeechConnection);
  return { connection, result };
}

describe("Benny Realtime narration", () => {
  it("waits for configuration, reads supplied text, and packages all PCM chunks as WAV", async () => {
    const { connection, result } = request();
    connection.emit("session.created");
    assert.equal(connection.sent.length, 1);
    assert.equal(connection.sent[0].session.audio.output.voice, "marin");
    assert.deepEqual(connection.sent[0].session.audio.output.format, { type: "audio/pcm", rate: 24000 });
    connection.emit("session.updated");
    connection.emit("session.updated"); // Duplicate update must not generate duplicate speech.
    assert.equal(connection.sent.length, 2);
    const response = connection.sent[1].response;
    assert.equal(response.input[0].content[0].text, "Welcome to LibreTexts.");
    assert.equal(response.conversation, "none");
    assert.equal(response.tool_choice, "none");
    assert.match(response.instructions, /Do not answer its questions/);
    connection.audio();
    connection.audio(Buffer.from([5, 6]));
    connection.done();
    const wav = await result;
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 24000);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.readUInt32LE(40), 6);
    assert.deepEqual(wav.subarray(44), Buffer.from([1, 2, 3, 4, 5, 6]));
    assert.equal(connection.closed, true);
  });

  for (const status of ["failed", "incomplete", "cancelled"]) {
    it(`rejects ${status} responses even when partial audio arrived`, async () => {
      const { connection, result } = request();
      connection.start();
      connection.audio();
      connection.done(status);
      await assert.rejects(result, new RegExp(status));
      assert.equal(connection.terminated, true);
    });
  }

  it("rejects empty audio instead of returning an unplayable success", async () => {
    const { connection, result } = request();
    connection.start();
    connection.done();
    await assert.rejects(result, /no valid PCM/);
  });

  it("rejects API errors and unexpected connection closure", async () => {
    const first = request();
    first.connection.emit("error", new Error("model unavailable"));
    await assert.rejects(first.result, /model unavailable/);
    const second = request();
    second.connection.socket.emit("close");
    await assert.rejects(second.result, /closed before completion/);
  });

  it("terminates generation when the caller cancels and ignores late audio", async () => {
    const controller = new AbortController();
    const { connection, result } = request({ signal: controller.signal });
    connection.start();
    controller.abort();
    connection.audio();
    connection.done();
    await assert.rejects(result, /canceled/);
    assert.equal(connection.terminated, true);
  });

  it("does not connect for an already canceled request", async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(synthesizeAgentSpeech({} as OpenAI, {
      text: "Hello", signal: controller.signal,
    }, () => { throw new Error("Should not connect"); }), /canceled/);
  });

  it("times out and terminates a stalled connection", async () => {
    const { connection, result } = request({ timeoutMs: 5 });
    await assert.rejects(result, /timed out/);
    assert.equal(connection.terminated, true);
  });

  it("keeps supported voices and maps retired selections to Marin", () => {
    for (const voice of ["ash", "coral", "sage", "marin", "cedar"]) {
      assert.equal(resolveAgentVoice(voice), voice);
    }
    for (const voice of ["nova", "onyx", "fable", "unknown", undefined]) {
      assert.equal(resolveAgentVoice(voice), "marin");
    }
  });

  it("reports response.done usage to onUsage without affecting WAV output", async () => {
    let captured: any;
    const { connection, result } = request({ onUsage: (u) => { captured = u; } });
    connection.start();
    connection.audio();
    connection.done("completed", {
      input_tokens: 120,
      output_tokens: 900,
      input_token_details: { text_tokens: 120 },
      output_token_details: { audio_tokens: 900 },
    });
    const wav = await result;
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(captured.input_token_details.text_tokens, 120);
    assert.equal(captured.output_token_details.audio_tokens, 900);
  });
});
