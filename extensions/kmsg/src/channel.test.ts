import { describe, expect, it } from "vitest";
import { kmsgPlugin } from "./channel.js";

describe("kmsgPlugin", () => {
  it("normalizes kmsg target prefixes", () => {
    const normalize = kmsgPlugin.messaging?.normalizeTarget;
    if (!normalize) {
      return;
    }

    expect(normalize("kmsg:Friends")).toBe("Friends");
    expect(normalize("kakao:Family")).toBe("Family");
    expect(normalize("General")).toBe("General");
  });
});
