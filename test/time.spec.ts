import { describe, expect, it } from "vitest";

import { formatSpaceTime, inQuietHours, parseSpaceTime, startOfSpaceDay } from "../src/lib/time";

describe("space time", () => {
  it("parses local wall time in the space zone and keeps explicit offsets", () => {
    expect(parseSpaceTime("2026-11-23T03:00", "Asia/Shanghai")!.toISOString()).toBe("2026-11-22T19:00:00.000Z");
    expect(parseSpaceTime("2026-11-23 03:00:30", "Asia/Shanghai")!.toISOString()).toBe("2026-11-22T19:00:30.000Z");
    expect(parseSpaceTime("2026-11-23T03:00+09:00", "Asia/Shanghai")!.toISOString()).toBe("2026-11-22T18:00:00.000Z");
    expect(parseSpaceTime("2026-11-23T03:00Z", "Asia/Shanghai")!.toISOString()).toBe("2026-11-23T03:00:00.000Z");
    expect(parseSpaceTime("3am", "Asia/Shanghai")).toBeNull();
  });

  it("handles daylight saving transitions", () => {
    // New York springs forward on 2026-03-08 at 02:00 → 03:00.
    expect(parseSpaceTime("2026-03-08T01:30", "America/New_York")!.toISOString()).toBe("2026-03-08T06:30:00.000Z");
    expect(parseSpaceTime("2026-03-08T03:30", "America/New_York")!.toISOString()).toBe("2026-03-08T07:30:00.000Z");
    expect(formatSpaceTime(new Date("2026-07-01T16:00:00Z"), "America/New_York")).toBe("2026-07-01 12:00");
  });

  it("finds the local start of day", () => {
    expect(startOfSpaceDay(new Date("2026-11-22T17:00:00Z"), "Asia/Shanghai").toISOString()).toBe("2026-11-22T16:00:00.000Z");
  });

  it("evaluates quiet hours that wrap midnight", () => {
    expect(inQuietHours(23 * 60, 22 * 60, 7 * 60)).toBe(true);
    expect(inQuietHours(6 * 60, 22 * 60, 7 * 60)).toBe(true);
    expect(inQuietHours(12 * 60, 22 * 60, 7 * 60)).toBe(false);
    expect(inQuietHours(12 * 60, null, null)).toBe(false);
  });
});
