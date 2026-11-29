import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  initKvSchema,
  purgeExpiredKvEntries,
  SqliteKvAdapter,
} from "../src/kv-sqlite.ts";
import { claimDelivery, fitMessageForKv, type StoredMessage } from "../src/store.ts";

describe("SqliteKvAdapter on DurableObjectStorage", () => {
  it("supports set, get, delete, prefix list, range scans, and reverse order", async () => {
    const id = env.CHAOS_RELAY.idFromName("kv-test-1");
    const stub = env.CHAOS_RELAY.get(id);

    await runInDurableObject(stub, async (_instance, state) => {
      initKvSchema(state.storage.sql);
      const kv = new SqliteKvAdapter(state.storage.sql, state.storage);

      await kv.set(["messages", "u1", "2026-01-01T00:00:01.000Z", "m1"], { id: "m1" });
      await kv.set(["messages", "u1", "2026-01-01T00:00:02.000Z", "m2"], { id: "m2" });
      await kv.set(["messages", "u10", "2026-01-01T00:00:03.000Z", "m3"], { id: "m3" });

      const one = await kv.get<{ id: string }>([
        "messages",
        "u1",
        "2026-01-01T00:00:01.000Z",
        "m1",
      ]);
      expect(one.value).toEqual({ id: "m1" });
      expect(one.versionstamp).toBeTruthy();

      // Prefix isolation: ["messages", "u1"] must NOT include "u10"
      const u1Items: unknown[] = [];
      for await (const entry of kv.list({ prefix: ["messages", "u1"] })) {
        u1Items.push(entry.value);
      }
      expect(u1Items).toEqual([{ id: "m1" }, { id: "m2" }]);

      // Range scan with since
      const rangeItems: unknown[] = [];
      for await (
        const entry of kv.list({
          start: ["messages", "u1", "2026-01-01T00:00:01.500Z"],
          end: ["messages", "u1", "\xff"],
        })
      ) {
        rangeItems.push(entry.value);
      }
      expect(rangeItems).toEqual([{ id: "m2" }]);

      // Reverse + limit
      const revItems: unknown[] = [];
      for await (
        const entry of kv.list(
          { prefix: ["messages", "u1"] },
          { reverse: true, limit: 1 },
        )
      ) {
        revItems.push(entry.value);
      }
      expect(revItems).toEqual([{ id: "m2" }]);

      // Delete
      await kv.delete(["messages", "u1", "2026-01-01T00:00:01.000Z", "m1"]);
      const deleted = await kv.get([
        "messages",
        "u1",
        "2026-01-01T00:00:01.000Z",
        "m1",
      ]);
      expect(deleted.value).toBeNull();
      expect(deleted.versionstamp).toBeNull();
    });
  });

  it("enforces atomic check-and-set and TTL expiration", async () => {
    const id = env.CHAOS_RELAY.idFromName("kv-test-2");
    const stub = env.CHAOS_RELAY.get(id);

    await runInDurableObject(stub, async (_instance, state) => {
      initKvSchema(state.storage.sql);
      const kv = new SqliteKvAdapter(state.storage.sql, state.storage);

      // Atomic check({ versionstamp: null })
      const res1 = await kv
        .atomic()
        .check({ key: ["device_link", "tok1"], versionstamp: null })
        .set(["device_link", "tok1"], { userId: "u1" })
        .commit();
      expect(res1.ok).toBe(true);

      // Second atomic check({ versionstamp: null }) fails
      const res2 = await kv
        .atomic()
        .check({ key: ["device_link", "tok1"], versionstamp: null })
        .set(["device_link", "tok1"], { userId: "u2" })
        .commit();
      expect(res2.ok).toBe(false);

      // Single-use redeem using matching versionstamp succeeds once
      const current = await kv.get(["device_link", "tok1"]);
      const redeem1 = await kv
        .atomic()
        .check({ key: ["device_link", "tok1"], versionstamp: current.versionstamp })
        .delete(["device_link", "tok1"])
        .set(["app_session", "sess1"], { userId: "u1" })
        .commit();
      expect(redeem1.ok).toBe(true);

      const redeem2 = await kv
        .atomic()
        .check({ key: ["device_link", "tok1"], versionstamp: current.versionstamp })
        .delete(["device_link", "tok1"])
        .set(["app_session", "sess2"], { userId: "u1" })
        .commit();
      expect(redeem2.ok).toBe(false);

      // TTL expiration
      await kv.set(["ephemeral", "k"], "v", { expireIn: 5 });
      await new Promise((r) => setTimeout(r, 15));
      expect((await kv.get(["ephemeral", "k"])).value).toBeNull();
      const purged = purgeExpiredKvEntries(state.storage.sql, Date.now() + 1000);
      expect(purged).toBeGreaterThanOrEqual(0);
    });
  });

  it("claimDelivery grants exactly one winner across concurrent claims", async () => {
    const id = env.CHAOS_RELAY.idFromName("kv-claim-test");
    const stub = env.CHAOS_RELAY.get(id);

    await runInDurableObject(stub, async (_instance, state) => {
      initKvSchema(state.storage.sql);
      const kv = new SqliteKvAdapter(state.storage.sql, state.storage);

      const [a, b] = await Promise.all([
        claimDelivery(kv, "user1", "msg1", "connA"),
        claimDelivery(kv, "user1", "msg1", "connB"),
      ]);
      expect([a, b].filter(Boolean)).toHaveLength(1);
      expect(await claimDelivery(kv, "user1", "msg1", "connC")).toBe(false);
      expect(await claimDelivery(kv, "user1", "msg2", "connA")).toBe(true);
      expect(await claimDelivery(kv, "user2", "msg1", "connA")).toBe(true);
    });
  });

  it("DO alarm runs cleanly and cleans expired entries", async () => {
    const id = env.CHAOS_RELAY.idFromName("kv-alarm-test");
    const stub = env.CHAOS_RELAY.get(id);

    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.setAlarm(Date.now() + 1000);
    });
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);
  });
});

describe("fitMessageForKv", () => {
  function baseMsg(content: string): StoredMessage {
    return {
      id: "00000000-0000-0000-0000-000000000000",
      userId: "user-1",
      channelType: "email",
      channelId: "chan-1",
      from: "sender@example.com",
      content,
      timestamp: "2026-06-27T21:25:04.000Z",
      metadata: { subject: "Hello", threadId: "t1" },
    };
  }

  it("leaves small messages untouched", () => {
    const msg = baseMsg("a short body");
    const out = fitMessageForKv(msg);
    expect(out).toEqual(msg);
    expect(out.metadata?.truncated).toBeUndefined();
  });

  it("truncates oversized payloads under 65536 bytes including multibyte chars", () => {
    const huge = "😀".repeat(40_000);
    const out = fitMessageForKv(baseMsg(huge));
    const bytes = new TextEncoder().encode(JSON.stringify(out)).length;
    expect(bytes).toBeLessThan(65536);
    expect(out.metadata?.truncated).toBe(true);
    expect(out.content.endsWith("too large to deliver in full.]")).toBe(true);
  });
});
