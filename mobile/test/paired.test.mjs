import { test } from "node:test";
import assert from "node:assert/strict";
import { invitation, phoneClient } from "../src/paired.js";
const origin = "https://host.example:8443",
  code = "a".repeat(43),
  token = "b".repeat(43);
test("accepts only exact HTTPS invites", () => {
  for (const o of [
    "http://host",
    "https://me:secret@host",
    "https://host/path",
    "https://host?q",
    "https://host#hash",
  ])
    assert.throws(() => invitation("AS1 " + o + " " + code));
  assert.deepEqual(invitation("AS1 " + origin + " " + code), { origin, code });
});
test("fixed endpoints, no redirects, transient outages preserve pairing, definitive denial forgets it", async () => {
  let stored,
    status = 200;
  const req = [];
  const c = phoneClient({
    now: () => 10,
    vault: {
      get: () => stored,
      set: (_, v) => (stored = v),
      remove: () => (stored = null),
    },
    http: async (x) => {
      req.push(x);
      return {
        status,
        data: x.method === "POST" ? { token, expires: 99 } : { brief: "new" },
      };
    },
  });
  const p = await c.pair("AS1 " + origin + " " + code);
  assert(!JSON.stringify(stored).includes(code));
  assert.equal((await c.load()).token, token);
  assert.equal(await c.refresh(p), "new");
  assert.deepEqual(
    req.map((x) => [x.url, x.method, x.disableRedirects]),
    [
      [origin + "/v1/pair", "POST", true],
      [origin + "/v1/brief", "GET", true],
    ],
  );
  status = 503;
  await assert.rejects(c.refresh(p));
  assert(stored);
  status = 401;
  await assert.rejects(c.refresh(p));
  assert.equal(stored, null);
});
