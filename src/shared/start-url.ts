// Shared by the server and client entry points, so it must not use Node APIs.

/**
 * The kind of device the user is on when your service opens the BankID app.
 * Detecting it is up to you.
 */
export type StartDevice = "phone" | "desktop";

/** Options for {@link startUrl}. */
export interface StartUrlOptions {
  /** The `autoStartToken` from the order response. */
  autoStartToken: string;
  /** Phone gives a web link the OS routes to the app; desktop a `bankid` link. */
  device: StartDevice;
  /**
   * A reference of your own that BankID puts in the resulting signature, such
   * as a hash of a file the user signs, as plain text. Desktop only: BankID's
   * mobile apps do not support it.
   */
  rpref?: string;
}

const base64Alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * The UTF-8 bytes of a string, without Node or `TextEncoder`. A lone surrogate
 * becomes U+FFFD, as `TextEncoder` does, since it has no UTF-8 form.
 */
const utf8 = (text: string): number[] => {
  const bytes: number[] = [];
  for (const char of text) {
    const point = char.codePointAt(0) as number;
    const code = point >= 0xd800 && point <= 0xdfff ? 0xfffd : point;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000)
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      );
    else
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      );
  }
  return bytes;
};

/** Base64 of the UTF-8 bytes of a string, without Node or `btoa`. */
const base64 = (text: string): string => {
  const bytes = utf8(text);
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const [a, b, c] = [bytes[index], bytes[index + 1], bytes[index + 2]];
    const triple = ((a as number) << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += base64Alphabet[(triple >> 18) & 63];
    out += base64Alphabet[(triple >> 12) & 63];
    out += b === undefined ? "=" : base64Alphabet[(triple >> 6) & 63];
    out += c === undefined ? "=" : base64Alphabet[triple & 63];
  }
  return out;
};

/** The `&rpref=` part of the start URL, empty without one. Throws a TypeError for a bad one. */
const rprefParameter = (rpref: unknown, device: StartDevice): string => {
  if (rpref === undefined) return "";
  if (typeof rpref !== "string")
    throw new TypeError("startUrl: rpref must be a string");
  if (device !== "desktop")
    throw new TypeError(
      'startUrl: rpref is only supported with device "desktop"',
    );
  const encoded = encodeURIComponent(base64(rpref));
  if (encoded.length < 8 || encoded.length > 255)
    throw new TypeError(
      "startUrl: rpref must be 8 to 255 bytes once base64- and URL-encoded",
    );
  return `&rpref=${encoded}`;
};

/**
 * The URL that opens the BankID app on the same device for an order, as
 * described in BankID's autostart guide, with your `rpref` on a desktop. It
 * never adds a `redirect` parameter: pass the return URL in the order instead.
 */
export function startUrl({
  autoStartToken,
  device,
  rpref,
}: StartUrlOptions): string {
  if (typeof autoStartToken !== "string" || autoStartToken === "") {
    throw new TypeError("startUrl needs a non-empty autoStartToken");
  }
  const query = `?autostarttoken=${encodeURIComponent(autoStartToken)}`;
  switch (device) {
    case "phone":
      rprefParameter(rpref, device);
      return `https://app.bankid.com/${query}`;
    case "desktop":
      return `bankid:///${query}${rprefParameter(rpref, device)}`;
    default:
      throw new TypeError(
        `startUrl does not know the device "${String(device)}"`,
      );
  }
}
