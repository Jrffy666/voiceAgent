import { describe, expect, it } from "vitest";

import { getMessageText, hasToolPart } from "../../src/chat-utils";

describe("chat message rendering helpers", () => {
  it("joins only text parts", () => {
    expect(
      getMessageText({
        parts: [
          { type: "text", text: "本周共有 " },
          { type: "tool-get_visit_summary" },
          { type: "text", text: "12 辆车。" },
        ],
      }),
    ).toBe("本周共有 12 辆车。");
  });

  it("recognizes static and dynamic tool parts", () => {
    expect(hasToolPart({ parts: [{ type: "tool-get_visit_summary" }] })).toBe(true);
    expect(hasToolPart({ parts: [{ type: "dynamic-tool" }] })).toBe(true);
    expect(hasToolPart({ parts: [{ type: "text", text: "完成" }] })).toBe(false);
  });
});
