// Unit tests for store helpers.
// Run with: npm run test:unit

import { expect, test } from "vitest";
import { fitMessageForKv, type StoredMessage } from "../store.ts";

const KV_MAX_VALUE_BYTES = 65536;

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

test("fitMessageForKv leaves a small message untouched", () => {
  const msg = baseMsg("a short body");
  const out = fitMessageForKv(msg);
  expect(out).toEqual(msg);
  expect(out.metadata?.truncated).toBeUndefined();
});

test("fitMessageForKv truncates an oversized body to fit the KV limit", () => {
  const huge = "x".repeat(200_000); // ~200KB, well over the 64KB cap
  const out = fitMessageForKv(baseMsg(huge));

  const serializedBytes = new TextEncoder().encode(JSON.stringify(out)).length;
  expect(serializedBytes).toBeLessThan(KV_MAX_VALUE_BYTES);

  expect(out.metadata?.truncated).toBe(true);
  expect(out.metadata?.originalContentBytes).toBe(200_000);
  expect(out.content.endsWith("too large to deliver in full.]")).toBe(true);
});

test("fitMessageForKv truncates on a multibyte boundary without throwing", () => {
  // Emoji are 4 bytes each in UTF-8; a byte-slice may split one — must not throw.
  const huge = "😀".repeat(40_000); // ~160KB
  const out = fitMessageForKv(baseMsg(huge));
  const serializedBytes = new TextEncoder().encode(JSON.stringify(out)).length;
  expect(serializedBytes).toBeLessThan(KV_MAX_VALUE_BYTES);
  expect(out.metadata?.truncated).toBe(true);
});
