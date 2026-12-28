import { describe, expect, it } from "vitest";
import { mapGraphCommunity, mapMessage, References, toIso, toYammerGroupId } from "../src/engage/mappers.js";

describe("mappers", () => {
  it("decodes Graph community IDs to Yammer group IDs", () => {
    const enc = Buffer.from('{"_type":"Group","id":"12345"}').toString("base64");
    expect(toYammerGroupId(enc)).toBe("12345");
    expect(toYammerGroupId("98765")).toBe("98765");
    expect(toYammerGroupId("not-base64-json")).toBe("not-base64-json");
  });

  it("converts Yammer timestamps to ISO", () => {
    expect(toIso("2025/03/04 05:06:07 +0000")).toBe("2025-03-04T05:06:07.000Z");
    expect(toIso(undefined)).toBeUndefined();
  });

  it("maps messages with references", () => {
    const refs = new References([
      { type: "user", id: 1, full_name: "A", email: "a@x" },
      { type: "group", id: 2, full_name: "G" },
    ]);
    const m = mapMessage(
      {
        id: 10,
        thread_id: 9,
        replied_to_id: 9,
        sender_id: 1,
        group_id: 2,
        body: { plain: "p", rich: "<p>p</p>" },
        liked_by: { count: 4 },
        web_url: "https://w",
        attachments: [{ id: 3, type: "file", name: "f.txt", download_url: "https://d", size: 1 }],
      },
      refs,
    );
    expect(m).toMatchObject({
      id: "10",
      thread_id: "9",
      replied_to_id: "9",
      body: "p",
      sender: { id: "1", name: "A" },
      community: { id: "2", name: "G" },
      like_count: 4,
    });
    expect(m.attachments?.[0]).toMatchObject({ id: "3", name: "f.txt", download_url: "https://d" });
  });

  it("maps Graph communities", () => {
    const c = mapGraphCommunity({ id: Buffer.from('{"_type":"Group","id":"7"}').toString("base64"), displayName: "X", description: "d", privacy: "private", groupId: "g" });
    expect(c).toMatchObject({ id: "7", name: "X", privacy: "private", m365_group_id: "g", source: "graph" });
  });
});
