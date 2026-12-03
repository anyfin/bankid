// The rules BankID's spec states for the fields every order request shares,
// checked on the request body as sent (text fields base64-encoded). The client
// runs them before sending and the fake runs them on what it receives, so both
// refuse the same requests. Problems name the field and the rule, never the
// value, since values are personal numbers, texts and device data.
import { Buffer } from "node:buffer";
import { isIP } from "node:net";
import { checkSimpleMarkdown } from "./simple-markdown.ts";

/** A broken rule: the field as sent (`a.b[0].c`) and what is wrong with it. */
export interface RequestProblem {
  field: string;
  reason: string;
}

export type Body = Record<string, unknown>;
export type Check = (
  value: unknown,
  field: string,
) => RequestProblem | undefined;

export const isObject = (value: unknown): value is Body =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const problem = (field: string, reason: string): RequestProblem => ({
  field,
  reason,
});

/**
 * Unicode code points, which is what the spec's string lengths count, such as
 * its 40-character limits and its `minLength` and `maxLength`.
 */
export const codePoints = (text: string): number => {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
};

const base64Pattern =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The text of a base64-encoded UTF-8 string, or undefined. */
export const decodeText = (value: string): string | undefined => {
  if (!base64Pattern.test(value)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.from(value, "base64"),
    );
  } catch {
    return undefined;
  }
};

export const optional =
  (check: Check): Check =>
  (value, field) =>
    value === undefined ? undefined : check(value, field);

export const required =
  (check: Check): Check =>
  (value, field) =>
    value === undefined ? problem(field, "is required") : check(value, field);

/** Runs checks on fields of an object, returning the first problem. */
export const fields = (
  object: Body,
  path: string,
  list: readonly [string, Check][],
): RequestProblem | undefined => {
  for (const [name, check] of list) {
    const found = check(object[name], path === "" ? name : `${path}.${name}`);
    if (found !== undefined) return found;
  }
  return undefined;
};

export const ipAddress: Check = (value, field) =>
  typeof value === "string" && isIP(value) !== 0
    ? undefined
    : problem(field, "must be an IPv4 or IPv6 address");

export const callInitiator: Check = (value, field) =>
  value === "user" || value === "RP"
    ? undefined
    : problem(field, 'must be "user" or "RP"');

export const personalNumber: Check = (value, field) =>
  typeof value === "string" && /^[0-9]{12}$/.test(value)
    ? undefined
    : problem(field, "must be 12 digits");

/** The caller and user fields every phone request schema requires. */
export const phoneUser: readonly [string, Check][] = [
  ["callInitiator", required(callInitiator)],
  ["personalNumber", required(personalNumber)],
];

/** `returnUrl`, on the requests that take one: 1 to 512 characters. */
export const returnUrl: Check = (value, field) =>
  typeof value === "string" && value !== "" && codePoints(value) <= 512
    ? undefined
    : problem(field, "must be a string of 1 to 512 characters");

/** A text field as sent: base64-encoded UTF-8, at most `max` characters encoded. */
export const encodedText =
  (max: number): Check =>
  (value, field) => {
    if (typeof value !== "string") return problem(field, "must be a string");
    if (value === "") return problem(field, "must not be empty");
    if (decodeText(value) === undefined)
      return problem(field, "must be base64-encoded UTF-8 text");
    if (value.length > max)
      return problem(
        field,
        `must be at most ${max} characters once base64-encoded`,
      );
    return undefined;
  };

const boolean: Check = (value, field) =>
  typeof value === "boolean" ? undefined : problem(field, "must be a boolean");

export const userVisibleDataFormat: Check = (value, field) =>
  value === "plaintext" || value === "simpleMarkdownV1"
    ? undefined
    : problem(field, 'must be "plaintext" or "simpleMarkdownV1"');

/** A string of `min` to `max` code points, the spec's `minLength` and `maxLength`. */
const text =
  (min: number, max: number): Check =>
  (value, field) =>
    typeof value === "string" &&
    codePoints(value) >= min &&
    codePoints(value) <= max
      ? undefined
      : problem(field, `must be a string of ${min} to ${max} characters`);

// The spec's referringDomain pattern is unanchored; its description allows
// only 0-9, a-z, "." and "-", which is what is checked.
const referringDomain: Check = (value, field) =>
  text(3, 253)(value, field) ??
  (/^[0-9a-z.-]*$/.test(value as string)
    ? undefined
    : problem(
        field,
        "may only hold 0-9, a-z, . and -; write an international domain name in punycode",
      ));

/** The members of the spec's `app` and `web` schemas, with their limits. */
const deviceMembers: Record<"app" | "web", readonly [string, Check][]> = {
  app: [
    ["appIdentifier", optional(text(2, 256))],
    ["deviceOS", optional(text(1, 128))],
    ["deviceIdentifier", optional(text(1, 64))],
    ["deviceModelName", optional(text(1, 128))],
  ],
  web: [
    ["deviceIdentifier", optional(text(1, 64))],
    ["referringDomain", optional(referringDomain)],
    ["userAgent", optional(text(1, 512))],
  ],
};

/**
 * `app` and `web`: the spec allows one or the other, not both, each with at
 * least one of its members.
 */
const appOrWeb = (body: Body): RequestProblem | undefined => {
  for (const kind of ["app", "web"] as const) {
    const value = body[kind];
    if (value === undefined) continue;
    const members = deviceMembers[kind];
    if (!isObject(value))
      return problem(kind, `must be an object with at least one of its fields`);
    if (!members.some(([name]) => Object.hasOwn(value, name)))
      return problem(
        kind,
        `needs at least one of ${members.map(([name]) => name).join(", ")}`,
      );
    const found = fields(value, kind, members);
    if (found !== undefined) return found;
  }
  if (body.app !== undefined && body.web !== undefined)
    return problem("app and web", "must not both be sent");
  return undefined;
};

/**
 * `stepUp`: `["mrtd"]`, or `mrtd` and `face` in either order. The extra
 * control guide says face alone is not allowed, since biometric processing
 * must be voluntary, and the spec says stepUp cannot be combined with `mrtd`.
 */
const stepUp =
  (mrtd: unknown): Check =>
  (value, field) => {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.length > 2 ||
      !value.every(item => item === "mrtd" || item === "face") ||
      new Set(value).size !== value.length ||
      !value.includes("mrtd")
    )
      return problem(field, 'must be ["mrtd"] or ["mrtd", "face"]');
    if (mrtd !== undefined)
      return problem(field, "must not be sent together with requirement.mrtd");
    return undefined;
  };

/**
 * `requirement`. Phone orders and `other.payment` carry the personal number
 * at the top level, and their requirement has none.
 */
const requirement =
  ({ withPersonalNumber }: { withPersonalNumber: boolean }): Check =>
  (value, path) => {
    if (!isObject(value)) return problem(path, "must be an object");
    return fields(value, path, [
      [
        "personalNumber",
        optional(
          withPersonalNumber
            ? personalNumber
            : (_, field) =>
                problem(
                  field,
                  "is not taken on this endpoint; send the top-level personalNumber",
                ),
        ),
      ],
      ["mrtd", optional(boolean)],
      ["pinCode", optional(boolean)],
      [
        "cardReader",
        optional((reader, field) =>
          reader === "class1" || reader === "class2"
            ? undefined
            : problem(field, 'must be "class1" or "class2"'),
        ),
      ],
      [
        "certificatePolicies",
        optional((policies, field) =>
          Array.isArray(policies) &&
          policies.every(policy => typeof policy === "string")
            ? undefined
            : problem(field, "must be an array of strings"),
        ),
      ],
      ["stepUp", optional(stepUp(value.mrtd))],
    ]);
  };

/** What each order endpoint takes besides its own required fields. */
interface Shape {
  /** Whether `returnUrl`, `returnRisk`, `web` and `app` are taken. */
  web: boolean;
  /** Whether `userVisibleDataFormat` is taken. */
  format: boolean;
  /** Whether `requirement.personalNumber` is taken. */
  requirementPersonalNumber: boolean;
}

/** The order endpoints these rules cover. */
export type OrderPath =
  | "/auth"
  | "/sign"
  | "/phone/auth"
  | "/phone/sign"
  | "/payment"
  | "/payment/bulk"
  | "/phone/payment"
  | "/phone/payment/bulk"
  | "/other/payment";

const shapes: Record<OrderPath, Shape> = {
  "/auth": { web: true, format: true, requirementPersonalNumber: true },
  "/sign": { web: true, format: true, requirementPersonalNumber: true },
  "/payment": { web: true, format: true, requirementPersonalNumber: true },
  // The bulk request schemas have no `userVisibleDataFormat`; the payment
  // rules refuse it with their own reason.
  "/payment/bulk": {
    web: true,
    format: false,
    requirementPersonalNumber: true,
  },
  "/other/payment": {
    web: true,
    format: true,
    requirementPersonalNumber: false,
  },
  "/phone/auth": { web: false, format: true, requirementPersonalNumber: false },
  "/phone/sign": { web: false, format: true, requirementPersonalNumber: false },
  "/phone/payment": {
    web: false,
    format: true,
    requirementPersonalNumber: false,
  },
  "/phone/payment/bulk": {
    web: false,
    format: false,
    requirementPersonalNumber: false,
  },
};

/**
 * Checks the optional fields an order endpoint shares with the others:
 * `userVisibleDataFormat`, `returnUrl`, `returnRisk`, `app` or `web`, and
 * `requirement`, each only on the endpoints whose schema has it. Returns the
 * first problem, or undefined.
 */
export const checkOrderOptions = (
  path: OrderPath,
  body: Body,
): RequestProblem | undefined => {
  const shape = shapes[path];
  const flat: [string, Check][] = [];
  if (shape.format)
    flat.push(["userVisibleDataFormat", optional(userVisibleDataFormat)]);
  if (shape.web)
    flat.push(
      ["returnUrl", optional(returnUrl)],
      ["returnRisk", optional(boolean)],
    );
  return (
    fields(body, "", flat) ??
    (shape.web ? appOrWeb(body) : undefined) ??
    fields(body, "", [
      [
        "requirement",
        optional(
          requirement({ withPersonalNumber: shape.requirementPersonalNumber }),
        ),
      ],
    ])
  );
};

/** `/auth`, `/sign` and their phone forms. */
export type StartPath = "/auth" | "/sign" | "/phone/auth" | "/phone/sign";

// The text the user signs is required; the limits are the spec's.
const startText: Record<StartPath, readonly [string, Check][]> = {
  "/auth": [
    ["userVisibleData", optional(encodedText(1500))],
    ["userNonVisibleData", optional(encodedText(1500))],
  ],
  "/phone/auth": [
    ["userVisibleData", optional(encodedText(1500))],
    ["userNonVisibleData", optional(encodedText(1500))],
  ],
  "/sign": [
    ["userVisibleData", required(encodedText(40_000))],
    ["userNonVisibleData", optional(encodedText(200_000))],
  ],
  "/phone/sign": [
    ["userVisibleData", required(encodedText(40_000))],
    ["userNonVisibleData", optional(encodedText(200_000))],
  ],
};

const startUser: Record<StartPath, readonly [string, Check][]> = {
  "/auth": [["endUserIp", required(ipAddress)]],
  "/sign": [["endUserIp", required(ipAddress)]],
  "/phone/auth": phoneUser,
  "/phone/sign": phoneUser,
};

/**
 * Checks an `/auth`, `/sign`, `/phone/auth` or `/phone/sign` request body as
 * sent against the spec: the user fields the endpoint requires, the text
 * fields and their limits, then the shared optional fields. Returns the first
 * problem, or undefined.
 */
export const checkStartBody = (
  path: StartPath,
  body: Body,
): RequestProblem | undefined =>
  fields(body, "", [...startUser[path], ...startText[path]]) ??
  checkOrderOptions(path, body);

/**
 * Checks `userVisibleData` against BankID's Simple Markdown rules when
 * `userVisibleDataFormat` is `"simpleMarkdownV1"`. BankID's server does not:
 * it starts the order, and the app fails it with `userCancel`. So only the
 * client runs this, never the fake. Returns the problem, or undefined.
 */
export const checkFormattedText = (body: Body): RequestProblem | undefined => {
  if (
    body.userVisibleDataFormat !== "simpleMarkdownV1" ||
    typeof body.userVisibleData !== "string"
  )
    return undefined;
  const text = decodeText(body.userVisibleData);
  if (text === undefined) return undefined;
  const found = checkSimpleMarkdown(text);
  return found === undefined
    ? undefined
    : problem(
        "userVisibleData",
        `is not valid simpleMarkdownV1: line ${found.line}: ${found.reason}`,
      );
};
