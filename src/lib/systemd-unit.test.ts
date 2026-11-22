import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("systemd unit", () => {
  it("restarts always and binds the desk to 127.0.0.1 without a token", () => {
    const unit = readFileSync(new URL("../../ops/datum.service", import.meta.url), "utf8");
    expect(unit).toMatch(/^Restart=always$/m);
    expect(unit).toContain("127.0.0.1");
    expect(unit).not.toContain("0.0.0.0");
    expect(unit).not.toMatch(/DASH_TOKEN\s*=/);
    expect(unit).not.toMatch(/SESSION_SECRET\s*=/);
  });
});
