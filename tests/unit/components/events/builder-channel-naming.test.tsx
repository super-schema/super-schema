// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelsSection } from "@/features/events/builder/sections/ChannelsSection";
import { addSuggestedChannel, conventionState } from "@/features/events/builder/channel-suggestion";
import { DEFAULT_CHANNEL_NAMING, type ChannelNamingContext } from "@/lib/events/channel-naming";
import { emptyEventDocument, type DocChannelProtocol } from "@/lib/events/document/types";
import type { BuilderOptions } from "@/features/events/builder/EventBuilder";
import { renderSection } from "./builder-harness";

vi.mock("@/app/(dashboard)/schemas/[domainSlug]/[productSlug]/event-actions", () => ({
  getExternalRefStatusesAction: () => Promise.resolve({ success: false, error: "unavailable" }),
  getExternalVersionItemsAction: () => Promise.resolve({ success: false, error: "unavailable" }),
}));
afterEach(cleanup);

const scope = { tenant: "paypal", domain: "compliance", product: "onescm", eventName: "ScmCaseClosed" };
const pulsarNaming: ChannelNamingContext = {
  convention: { ...DEFAULT_CHANNEL_NAMING }, scope,
  platform: { type: "pulsar", host: "pulsar.example.com:6651" },
};
const kafkaNaming: ChannelNamingContext = { convention: { ...DEFAULT_CHANNEL_NAMING }, scope, platform: { type: "kafka", kafka: { partitions: 6 } } };
const options = (channelNaming: ChannelNamingContext, servers = true): BuilderOptions => ({
  entityOptions: [], libraryTraits: [], channelNaming, eventAuthoring: { servers, channels: true },
});

describe("addSuggestedChannel", () => {
  it("starts on the domain's platform with the convention's address, bindings and server", () => {
    const { doc, key } = addSuggestedChannel(emptyEventDocument("Cases"), pulsarNaming, { serversEditable: true });
    expect(key).toBe("scm-case-closed");
    expect(doc.channels[0]).toMatchObject({
      key: "scm-case-closed", protocols: [{ protocol: "pulsar", address: "persistent://compliance/onescm/scm-case-closed", bindings: { namespace: "onescm", persistence: "persistent" }, serverKeys: [doc.servers[0].key] }],
    });
    expect(doc.servers[0]).toMatchObject({ protocol: "pulsar", host: "pulsar.example.com:6651", bindings: { pulsar: { tenant: "compliance" } } });
  });

  it("reuses a server with the same host, and adds none when servers are not editable", () => {
    const first = addSuggestedChannel(emptyEventDocument("Cases"), pulsarNaming, { serversEditable: true }).doc;
    const second = addSuggestedChannel(first, pulsarNaming, { serversEditable: true }).doc;
    expect(second.servers).toHaveLength(1);
    expect(second.channels[1].protocols[0].serverKeys).toEqual(first.channels[0].protocols[0].serverKeys);
    expect(addSuggestedChannel(emptyEventDocument("Cases"), pulsarNaming, { serversEditable: false }).doc.servers).toHaveLength(0);
  });

  it("without a convention behaves as before: placeholder key, no address, the first server's protocol", () => {
    const { doc, key } = addSuggestedChannel(emptyEventDocument("Cases"), undefined, { serversEditable: true });
    expect(key).toBe("channel");
    expect(doc.channels[0]).toEqual({ key: "channel", protocols: [{ address: null, protocol: "kafka", serverKeys: [] }], messageKeys: [] });
  });
});

describe("conventionState", () => {
  const base: DocChannelProtocol = { address: "compliance.onescm.scm-case-closed", protocol: "kafka", serverKeys: [] };

  it("reports follows, custom and none", () => {
    expect(conventionState(base, kafkaNaming)).toEqual({ kind: "follows", address: base.address });
    expect(conventionState({ ...base, address: "x" }, kafkaNaming)).toEqual({ kind: "custom", address: base.address });
    expect(conventionState(base, undefined)).toEqual({ kind: "none" });
  });
});

describe("Channels section with a naming convention", () => {
  it("adds a channel on the convention, flags an override, and puts it back", () => {
    const { probe } = renderSection(ChannelsSection, { doc: emptyEventDocument("Cases"), options: options(kafkaNaming, false) });
    fireEvent.click(screen.getByTestId("channel-empty-add"));
    expect(probe.draft.doc.channels[0].protocols[0]).toMatchObject({ address: "compliance.onescm.scm-case-closed", protocol: "kafka", bindings: { partitions: 6 } });
    expect(screen.queryByTestId("channel-box-0-convention")).toBeNull(); // following the convention needs no note

    fireEvent.change(screen.getByTestId("channel-box-0-address"), { target: { value: "legacy.case.closed" } });
    expect(screen.getByTestId("channel-box-0-convention").dataset.state).toBe("custom");
    expect(screen.getByTestId("channel-box-0-convention").textContent).toContain("compliance.onescm.scm-case-closed");

    fireEvent.click(screen.getByTestId("channel-box-0-convention-use"));
    expect(probe.draft.doc.channels[0].protocols[0].address).toBe("compliance.onescm.scm-case-closed");
    expect(screen.queryByTestId("channel-box-0-convention")).toBeNull();
  });
});
