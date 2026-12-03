// The fake's request checks: the client's rules, as the `details` text of an
// `invalidParameters` error. Like BankID's server, the fake does not check
// Simple Markdown.
import {
  checkPaymentBody,
  checkPaymentRequired,
  type PaymentPath,
} from "../payment.ts";
import {
  checkOrderOptions,
  checkStartBody,
  formatPath,
  isObject,
  type Body,
  type RequestProblem,
  type StartPath,
} from "../rules.ts";

export { isObject, type Body };

// BankID's only documented details texts are "No such order" and "Incorrect
// personalNumber", so the fake follows the second one's wording.
const incorrect = (field: string): string => `Incorrect ${field}`;

/** Objects whose members the fake names alone, as BankID names the personal number. */
const namedByMember = new Set(["requirement", "app", "web"]);

const details = (found: RequestProblem | undefined): string | undefined => {
  if (found === undefined) return undefined;
  const [top, ...rest] = found.path;
  const member = rest.at(-1);
  return incorrect(
    typeof top === "string" && namedByMember.has(top) && member !== undefined
      ? String(member)
      : formatPath(found.path),
  );
};

type DetailsCheck = (body: Body) => string | undefined;

const start =
  (path: StartPath): DetailsCheck =>
  body =>
    details(checkStartBody(path, body));

/** Checks an `/auth` request body. */
export const checkAuth: DetailsCheck = start("/auth");

/** Checks a `/sign` request body. */
export const checkSign: DetailsCheck = start("/sign");

/** Checks a `/phone/auth` request body. */
export const checkPhoneAuth: DetailsCheck = start("/phone/auth");

/** Checks a `/phone/sign` request body. */
export const checkPhoneSign: DetailsCheck = start("/phone/sign");

/** Checks a `/collect` or `/cancel` request body. */
export const checkOrderRef: DetailsCheck = body =>
  typeof body.orderRef === "string" && body.orderRef !== ""
    ? undefined
    : incorrect("orderRef");

const payment =
  (path: PaymentPath): DetailsCheck =>
  body =>
    details(
      checkPaymentRequired(path, body) ??
        checkOrderOptions(path, body) ??
        checkPaymentBody(path, body),
    );

/** Checks a `/payment` request body. */
export const checkPayment: DetailsCheck = payment("/payment");

/** Checks a `/payment/bulk` request body. */
export const checkPaymentBulk: DetailsCheck = payment("/payment/bulk");

/** Checks a `/phone/payment` request body. */
export const checkPhonePayment: DetailsCheck = payment("/phone/payment");

/** Checks a `/phone/payment/bulk` request body. */
export const checkPhonePaymentBulk: DetailsCheck = payment(
  "/phone/payment/bulk",
);

/** Checks an `/other/payment` request body. */
export const checkOtherPayment: DetailsCheck = payment("/other/payment");
