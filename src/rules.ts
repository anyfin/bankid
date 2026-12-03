// The spec's rules for the fields every order request shares, checked on the
// body as sent, by the client before sending and by the fake on receipt.
// Problems name the field and the rule, never the value.
import { Buffer } from "node:buffer";
import { isIP } from "node:net";
import type { PaymentPath } from "./payment.ts";
import { checkSimpleMarkdown } from "./simple-markdown.ts";

/**
 * Where a field is in the body as sent: its name and its parents' names from
 * the top, with an array index as a number, such as
 * `["userVisibleTransactionBulk", "payments", 0, "riskFlags"]`.
 */
export type FieldPath = readonly (string | number)[];

/** A broken rule: the field, and what is wrong with it. */
export interface RequestProblem {
  path: FieldPath;
  reason: string;
}

export type Body = Record<string, unknown>;
export type Check = (
  value: unknown,
  path: FieldPath,
) => RequestProblem | undefined;

export const isObject = (value: unknown): value is Body =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const problem = (path: FieldPath, reason: string): RequestProblem => ({
  path,
  reason,
});

/**
 * A field path as text, such as `a.b[0].c`, with each name passed through
 * `name`.
 */
export const formatPath = (
  path: FieldPath,
  name: (segment: string) => string = segment => segment,
): string =>
  path
    .map((segment, index) =>
      typeof segment === "number"
        ? `[${segment}]`
        : index === 0
          ? name(segment)
          : `.${name(segment)}`,
    )
    .join("");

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
  path: FieldPath,
  list: readonly [string, Check][],
): RequestProblem | undefined => {
  for (const [name, check] of list) {
    const found = check(object[name], [...path, name]);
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

/**
 * A text field as sent, at most `max` characters: base64-encoded UTF-8, or
 * with `anyBytes` any base64, since the spec lets `userNonVisibleData` hold
 * binary data such as a hash.
 */
export const encodedText =
  (max: number, { anyBytes = false }: { anyBytes?: boolean } = {}): Check =>
  (value, field) => {
    if (typeof value !== "string") return problem(field, "must be a string");
    if (value === "") return problem(field, "must not be empty");
    if (anyBytes ? !base64Pattern.test(value) : decodeText(value) === undefined)
      return problem(
        field,
        anyBytes
          ? "must be base64-encoded"
          : "must be base64-encoded UTF-8 text",
      );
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
      return problem(
        [kind],
        "must be an object with at least one of its fields",
      );
    // A member set to undefined is dropped when the body is sent as JSON.
    if (!members.some(([name]) => value[name] !== undefined))
      return problem(
        [kind],
        `needs at least one of ${members.map(([name]) => name).join(", ")}`,
      );
    const found = fields(value, [kind], members);
    if (found !== undefined) return found;
  }
  // The rule is about the pair, so its path is one name for both.
  if (body.app !== undefined && body.web !== undefined)
    return problem(["app and web"], "must not both be sent");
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
  ({ takesPersonalNumber }: { takesPersonalNumber: boolean }): Check =>
  (value, path) => {
    if (!isObject(value)) return problem(path, "must be an object");
    return fields(value, path, [
      [
        "personalNumber",
        optional(
          takesPersonalNumber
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

/** `/auth`, `/sign` and their phone forms. */
export type StartPath = "/auth" | "/sign" | "/phone/auth" | "/phone/sign";

/** The order endpoints these rules cover. */
export type OrderPath = StartPath | PaymentPath;

/** The optional fields each order endpoint takes besides its own. */
interface EndpointFields {
  /** `returnUrl`, `returnRisk`, `web` and `app`. */
  takesWebFields: boolean;
  /** `userVisibleDataFormat`. */
  takesFormat: boolean;
  /** `requirement.personalNumber`. */
  takesRequirementPersonalNumber: boolean;
}

const endpointFields: Record<OrderPath, EndpointFields> = {
  "/auth": {
    takesWebFields: true,
    takesFormat: true,
    takesRequirementPersonalNumber: true,
  },
  "/sign": {
    takesWebFields: true,
    takesFormat: true,
    takesRequirementPersonalNumber: true,
  },
  "/payment": {
    takesWebFields: true,
    takesFormat: true,
    takesRequirementPersonalNumber: true,
  },
  // The bulk request schemas have no `userVisibleDataFormat`; the payment
  // rules refuse it with their own reason.
  "/payment/bulk": {
    takesWebFields: true,
    takesFormat: false,
    takesRequirementPersonalNumber: true,
  },
  "/other/payment": {
    takesWebFields: true,
    takesFormat: true,
    takesRequirementPersonalNumber: false,
  },
  "/phone/auth": {
    takesWebFields: false,
    takesFormat: true,
    takesRequirementPersonalNumber: false,
  },
  "/phone/sign": {
    takesWebFields: false,
    takesFormat: true,
    takesRequirementPersonalNumber: false,
  },
  "/phone/payment": {
    takesWebFields: false,
    takesFormat: true,
    takesRequirementPersonalNumber: false,
  },
  "/phone/payment/bulk": {
    takesWebFields: false,
    takesFormat: false,
    takesRequirementPersonalNumber: false,
  },
};

/** Checks the optional fields an endpoint shares with other order endpoints. */
export const checkOrderOptions = (
  path: OrderPath,
  body: Body,
): RequestProblem | undefined => {
  const takes = endpointFields[path];
  const flat: [string, Check][] = [];
  if (takes.takesFormat)
    flat.push(["userVisibleDataFormat", optional(userVisibleDataFormat)]);
  if (takes.takesWebFields)
    flat.push(
      ["returnUrl", optional(returnUrl)],
      ["returnRisk", optional(boolean)],
    );
  return (
    fields(body, [], flat) ??
    (takes.takesWebFields ? appOrWeb(body) : undefined) ??
    fields(
      body,
      [],
      [
        [
          "requirement",
          optional(
            requirement({
              takesPersonalNumber: takes.takesRequirementPersonalNumber,
            }),
          ),
        ],
      ],
    )
  );
};

// The text the user signs is required; the limits are the spec's.
const startText: Record<StartPath, readonly [string, Check][]> = {
  "/auth": [
    ["userVisibleData", optional(encodedText(1500))],
    ["userNonVisibleData", optional(encodedText(1500, { anyBytes: true }))],
  ],
  "/phone/auth": [
    ["userVisibleData", optional(encodedText(1500))],
    ["userNonVisibleData", optional(encodedText(1500, { anyBytes: true }))],
  ],
  "/sign": [
    ["userVisibleData", required(encodedText(40_000))],
    ["userNonVisibleData", optional(encodedText(200_000, { anyBytes: true }))],
  ],
  "/phone/sign": [
    ["userVisibleData", required(encodedText(40_000))],
    ["userNonVisibleData", optional(encodedText(200_000, { anyBytes: true }))],
  ],
};

const startUser: Record<StartPath, readonly [string, Check][]> = {
  "/auth": [["endUserIp", required(ipAddress)]],
  "/sign": [["endUserIp", required(ipAddress)]],
  "/phone/auth": phoneUser,
  "/phone/sign": phoneUser,
};

/** Checks an `/auth`, `/sign`, `/phone/auth` or `/phone/sign` request body. */
export const checkStartBody = (
  path: StartPath,
  body: Body,
): RequestProblem | undefined =>
  fields(body, [], [...startUser[path], ...startText[path]]) ??
  checkOrderOptions(path, body);

/**
 * Checks formatted `userVisibleData` against Simple Markdown. Only the client
 * runs it: like BankID's server, the fake accepts invalid formatting.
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
        ["userVisibleData"],
        `is not valid simpleMarkdownV1: line ${found.line}: ${found.reason}`,
      );
};
