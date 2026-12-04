import { describe, expect, it } from "vitest";
import { isEventSectionEnabled, lockedChannelBindingKeys, normalizeEventAuthoring } from "@/lib/events/authoring";

describe("event authoring configuration", () => {
  it.each([undefined, null, [], {}, { servers: "true", channels: 1 }])("defaults both editors off for %j", (value) => {
    expect(normalizeEventAuthoring(value)).toEqual({ servers: false, channels: false });
  });
  it("enables each editor independently with an explicit boolean", () => {
    const configuration = normalizeEventAuthoring({ servers: true });
    expect(isEventSectionEnabled("servers", configuration)).toBe(true);
    expect(isEventSectionEnabled("channels", configuration)).toBe(false);
    expect(isEventSectionEnabled("metadata", configuration)).toBe(true);
    expect(isEventSectionEnabled("messages", configuration)).toBe(true);
    expect(isEventSectionEnabled("channels", { servers: false, channels: true })).toBe(true);
  });
  it("locks the Kafka topic name override unless the tenant allows it", () => {
    expect(normalizeEventAuthoring({ channelTopicOverride: "yes" })).not.toHaveProperty("channelTopicOverride");
    expect(normalizeEventAuthoring({ channelTopicOverride: true }).channelTopicOverride).toBe(true);
    expect(lockedChannelBindingKeys("kafka")).toEqual(["topic"]);
    expect(lockedChannelBindingKeys("Kafka", { servers: false, channels: false })).toEqual(["topic"]);
    expect(lockedChannelBindingKeys("kafka", { servers: false, channels: false, channelTopicOverride: true })).toEqual([]);
    expect(lockedChannelBindingKeys("pulsar")).toEqual([]);
  });
  it("disables only infrastructure sections when configuration is absent", () => {
    expect(isEventSectionEnabled("servers")).toBe(false);
    expect(isEventSectionEnabled("channels")).toBe(false);
    expect(isEventSectionEnabled("operations")).toBe(true);
  });
});
