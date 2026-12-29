import assert from "node:assert/strict";
import { test } from "node:test";
import { sign, verify } from "../lib/session.js";

const KEY = "k".repeat(40);

test("session: signed, checked, and too old or changed is nothing", async () => {
  const t = await sign({ u: "123456789", n: "Ann", exp: Date.now() + 60_000 }, KEY);
  assert.equal((await verify(t, KEY)).u, "123456789");
  assert.equal(await verify(t, "x".repeat(40)), null);
  const [body, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ u: "999999999", exp: Date.now() + 60_000 })).toString("base64url");
  assert.equal(await verify(`${forged}.${sig}`, KEY), null);
  assert.equal(await verify(`${body}.${sig}.x`, KEY), null);
  assert.equal(await verify(await sign({ u: "123456789", exp: Date.now() - 1 }, KEY), KEY), null);
  assert.equal(await verify(await sign({ u: "not-an-id", exp: Date.now() + 60_000 }, KEY), KEY), null);
});
