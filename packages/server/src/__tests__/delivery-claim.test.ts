// Exactly-once delivery among connections sharing one identity.
import { describe, expect, test } from "vitest";
import { claimDelivery } from "../store.ts";
import { InMemoryKvAdapter } from "./test-helpers.ts";

describe("claimDelivery", () => {
  const kv = new InMemoryKvAdapter();

  test("exactly one racing connection wins a message", async () => {
    const [a, b] = await Promise.all([
      claimDelivery(kv, "user1", "msg1", "connA"),
      claimDelivery(kv, "user1", "msg1", "connB"),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  test("a later claim on the same message loses", async () => {
    expect(await claimDelivery(kv, "user1", "msg1", "connC")).toBe(false);
  });

  test("a different message is independently claimable", async () => {
    expect(await claimDelivery(kv, "user1", "msg2", "connA")).toBe(true);
  });

  test("same message id, different user is independent", async () => {
    expect(await claimDelivery(kv, "user2", "msg1", "connA")).toBe(true);
  });
});
