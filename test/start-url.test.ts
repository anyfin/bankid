import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { startUrl } from "../src/client/index.ts";

describe("startUrl", () => {
  it("opens the BankID app through a web link on a phone", () => {
    expect(startUrl({ autoStartToken: "abc-123", device: "phone" })).toBe(
      "https://app.bankid.com/?autostarttoken=abc-123",
    );
  });

  it("opens the BankID app through the bankid scheme on a desktop", () => {
    expect(startUrl({ autoStartToken: "abc-123", device: "desktop" })).toBe(
      "bankid:///?autostarttoken=abc-123",
    );
  });

  it("encodes a token that has characters with a meaning in URLs", () => {
    const autoStartToken = "a b&c=d?e#f/g+h%i";
    const encoded = "a%20b%26c%3Dd%3Fe%23f%2Fg%2Bh%25i";
    expect(startUrl({ autoStartToken, device: "phone" })).toBe(
      `https://app.bankid.com/?autostarttoken=${encoded}`,
    );
    expect(startUrl({ autoStartToken, device: "desktop" })).toBe(
      `bankid:///?autostarttoken=${encoded}`,
    );
  });

  it.each(["phone", "desktop"] as const)(
    "never adds a redirect parameter on %s",
    device => {
      const url = startUrl({ autoStartToken: "redirect=x&redirect", device });
      expect(new URL(url).searchParams.has("redirect")).toBe(false);
      expect([...new URL(url).searchParams.keys()]).toEqual(["autostarttoken"]);
    },
  );

  it("adds rpref on a desktop, base64- and then URL-encoded", () => {
    const rpref = "file-sha256:åäö+/=";
    const url = startUrl({ autoStartToken: "abc", device: "desktop", rpref });
    const expected = encodeURIComponent(
      Buffer.from(rpref, "utf8").toString("base64"),
    );
    expect(url).toBe(`bankid:///?autostarttoken=abc&rpref=${expected}`);
    expect(
      Buffer.from(
        new URL(url).searchParams.get("rpref") as string,
        "base64",
      ).toString("utf8"),
    ).toBe(rpref);
  });

  it("encodes rpref as UTF-8, including characters outside the BMP", () => {
    for (const rpref of ["abcdef", "é😀x", "𝄞𝄞"])
      expect(
        startUrl({ autoStartToken: "abc", device: "desktop", rpref }),
      ).toBe(
        `bankid:///?autostarttoken=abc&rpref=${encodeURIComponent(Buffer.from(rpref, "utf8").toString("base64"))}`,
      );
  });

  it("encodes a lone surrogate in rpref as U+FFFD, as TextEncoder does", () => {
    expect(
      startUrl({
        autoStartToken: "abc",
        device: "desktop",
        rpref: "abc\ud800def",
      }),
    ).toBe(
      `bankid:///?autostarttoken=abc&rpref=${encodeURIComponent(Buffer.from("abc\ufffddef", "utf8").toString("base64"))}`,
    );
  });

  it.each([
    [
      "on a phone",
      "phone",
      "a reference",
      /only supported with device "desktop"/,
    ],
    ["shorter than 8 bytes once encoded", "desktop", "abc", /8 to 255 bytes/],
    [
      "longer than 255 bytes once encoded",
      "desktop",
      "x".repeat(200),
      /8 to 255 bytes/,
    ],
    ["that is not a string", "desktop", 42, /must be a string/],
  ] as const)("rejects an rpref %s", (_, device, rpref, message) => {
    expect(() =>
      startUrl({ autoStartToken: "abc", device, rpref: rpref as string }),
    ).toThrow(message);
  });

  it("rejects an empty token", () => {
    expect(() => startUrl({ autoStartToken: "", device: "phone" })).toThrow(
      /autoStartToken/,
    );
  });

  it("rejects an unknown device", () => {
    expect(() =>
      startUrl({ autoStartToken: "abc", device: "tablet" as "phone" }),
    ).toThrow(/tablet/);
  });
});
