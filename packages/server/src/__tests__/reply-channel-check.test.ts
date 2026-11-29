// checkReplyChannel: the journal-xk4 guard — a reply must name a registered
// channel before anything is stored or sent, and success resolves to the
// channel identity the relay actually dispatched to.
import { describe, expect, test } from "vitest";
import type { ChannelConfig } from "@chaos/shared";
import { channelLabel, checkReplyChannel } from "../channels/responder.ts";

function ch(over: Partial<ChannelConfig>): ChannelConfig {
  return {
    id: "ch-1",
    type: "webhook",
    direction: "bidirectional",
    agentId: "",
    enabled: true,
    metadata: {},
    ...over,
  };
}

describe("checkReplyChannel", () => {
  test("unknown channelId is refused and names the id", () => {
    const res = checkReplyChannel([ch({ id: "real", type: "telegram" })], {
      channelType: "telegram",
      channelId: "typo-426c",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("typo-426c");
      expect(res.error).toContain("real");
      expect(res.error).toContain("Refused");
    }
  });

  test("no channels at all is refused with a bare reason", () => {
    const res = checkReplyChannel([], {
      channelType: "telegram",
      channelId: "x",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("no registered channels");
    }
  });

  test("type mismatch is refused naming both types", () => {
    const res = checkReplyChannel([ch({ id: "wh", type: "webhook" })], {
      channelType: "telegram",
      channelId: "wh",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('"telegram"');
      expect(res.error).toContain('"webhook"');
    }
  });

  test("matching id and type resolves the channel", () => {
    const res = checkReplyChannel(
      [ch({ id: "wh", type: "webhook", name: "Deploys" })],
      { channelType: "webhook", channelId: "wh" },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.channel.id).toBe("wh");
      expect(res.channel.type).toBe("webhook");
      expect(res.channel.label).toBe("Deploys");
    }
  });

  test("absent channelType skips the mismatch check", () => {
    const res = checkReplyChannel(
      [
        ch({
          id: "tg",
          type: "telegram",
          metadata: { botUsername: "paul_bot" },
        }),
      ],
      { channelType: "", channelId: "tg" },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.channel.type).toBe("telegram");
      expect(res.channel.label).toBe("@paul_bot");
    }
  });

  test("label prefers name + handle, falls back to the id", () => {
    expect(
      channelLabel(ch({ name: "Alerts", metadata: { botUsername: "bot" } })),
    ).toBe("Alerts (@bot)");
    expect(
      channelLabel(ch({ metadata: { inboundAddress: "a@relay.example" } })),
    ).toBe("a@relay.example");
    expect(channelLabel(ch({ id: "plain-id" }))).toBe("plain-id");
  });
});
