// Attachment validation for outbound replies (pass-through, never stored).
import { describe, expect, test } from "vitest";
import {
  decodeAttachment,
  validateAttachments,
} from "../channels/responder.ts";

describe("validateAttachments", () => {
  test("undefined is fine (no attachments)", () => {
    expect(validateAttachments(undefined)).toBeNull();
  });

  test("a valid image attachment passes", () => {
    expect(
      validateAttachments([
        {
          filename: "chart.png",
          mimeType: "image/png",
          dataBase64: btoa("hello"),
        },
      ]),
    ).toBeNull();
  });

  test("non-array rejected", () => {
    expect(typeof validateAttachments("nope")).toBe("string");
  });

  test("too many attachments rejected", () => {
    const a = {
      filename: "a.png",
      mimeType: "image/png",
      dataBase64: btoa("x"),
    };
    expect(typeof validateAttachments([a, a, a, a])).toBe("string");
  });

  test("path traversal in filename rejected", () => {
    expect(
      typeof validateAttachments([
        {
          filename: "../../etc/passwd",
          mimeType: "image/png",
          dataBase64: btoa("x"),
        },
      ]),
    ).toBe("string");
  });

  test("bad mime rejected", () => {
    expect(
      typeof validateAttachments([
        {
          filename: "a.png",
          mimeType: "not a mime",
          dataBase64: btoa("x"),
        },
      ]),
    ).toBe("string");
  });

  test("oversize rejected without decoding", () => {
    // ~6MB of base64 (8M chars) — must be rejected by length arithmetic.
    const big = "A".repeat(8 * 1024 * 1024);
    expect(
      typeof validateAttachments([
        {
          filename: "big.bin",
          mimeType: "application/octet-stream",
          dataBase64: big,
        },
      ]),
    ).toBe("string");
  });
});

test("decodeAttachment round-trips bytes", () => {
  const bytes = decodeAttachment({
    filename: "t.txt",
    mimeType: "text/plain",
    dataBase64: btoa("chaos"),
  });
  expect(new TextDecoder().decode(bytes)).toBe("chaos");
});
