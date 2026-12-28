// Run: node --test test/notify-nigeriasms.test.mjs  (no real SMS is sent)
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgres://x@127.0.0.1:1/x";
process.env.NIGERIASMS_API_TOKEN = "test-token";
const calls = [];
let reply;
globalThis.fetch = async (url, opts) => {
  calls.push({ url, body: JSON.parse(opts.body) });
  return new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), { status: reply.status });
};
const notify = await import("../src/notify.js");

test("NigeriaSMS request: SAFELINKS sender, 234 number, SMSala fields", async () => {
  reply = { status: 200, body: { messageId: "m1" } };
  assert.equal(notify.providerName(), "nigeriasms");
  assert.equal(await notify.sendViaNigeriaSMS(notify.normalizePhone("08031234567"), "Fast WiFi"), "m1");
  const c = calls.at(-1);
  assert.equal(c.url, "https://api2.smsala.com/SendSmsV2");
  assert.equal(c.body.sourceAddress, "SAFELINKS");
  assert.equal(c.body.destinationAddress, "2348031234567");
  assert.equal(c.body.messageText, "Fast WiFi");
  assert.equal(c.body.messageEncoding, "1");
  assert.equal(c.body.apiToken, "test-token");
});

test("NigeriaSMS failures are reported, not counted as sent", async () => {
  reply = { status: 200, body: { errorCode: "102", errorMessage: "Invalid apiToken" } };
  await assert.rejects(notify.sendViaNigeriaSMS("2348031234567", "x"), /Invalid apiToken/);
  reply = { status: 401, body: "Unauthorized" };
  await assert.rejects(notify.sendViaNigeriaSMS("2348031234567", "x"));
  reply = { status: 200, body: { status: "error", message: "Insufficient balance" } };
  await assert.rejects(notify.sendViaNigeriaSMS("2348031234567", "x"), /Insufficient/);
});
