// The admin app must never leak channel secrets to the browser.
import { expect, test } from "vitest";
import { maskChannel } from "../app.ts";
import type { ChannelConfig } from "@chaos/shared";

test("maskChannel redacts secret-looking metadata, keeps the rest", () => {
  const ch: ChannelConfig = {
    id: "ch1",
    name: "My bot",
    type: "telegram",
    direction: "bidirectional",
    agentId: "pi",
    enabled: true,
    metadata: {
      botToken: "123:secret-abc",
      apiKey: "sk-live-xyz",
      webhookSecret: "hunter2",
      chatId: "555",
      label: "public label",
    },
  };
  const masked = maskChannel(ch);
  const meta = masked.metadata as Record<string, unknown>;

  // Secrets redacted...
  expect(meta.botToken).toBe("••••••••");
  expect(meta.apiKey).toBe("••••••••");
  expect(meta.webhookSecret).toBe("••••••••");
  // ...non-secret values preserved.
  expect(meta.chatId).toBe("555");
  expect(meta.label).toBe("public label");
  // Identity fields kept for display.
  expect(masked.id).toBe("ch1");
  expect(masked.type).toBe("telegram");
  // No raw secret leaks anywhere in the serialised payload.
  expect(JSON.stringify(masked)).not.toContain("secret-abc");
  expect(JSON.stringify(masked)).not.toContain("sk-live-xyz");
});
