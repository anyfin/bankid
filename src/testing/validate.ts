// Request checks for the fake, from the request schemas in BankID's spec.
// Each check returns the `details` text for an `invalidParameters` error, or
// undefined when the request is valid. The rules are the ones the client runs
// before sending, so both refuse the same requests. The fake does not check
// Simple Markdown, since BankID's server does not either.
import {
  checkPaymentBody,
  checkPaymentRequired,
  type PaymentPath,
} from "../payment.ts";
import {
  checkOrderOptions,
  checkStartBody,
  isObject,
  type OrderPath,
  type RequestProblem,
  type StartPath,
} from "../rules.ts";

export type Body = Record<string, unknown>;

export { isObject };

// BankID's only documented details texts are "No such order" and "Incorrect
// personalNumber", so the fake follows the second one's wording. It names a
// member of `requirement`, `app` or `web` by its own name, as BankID does for
// the personal number.
const incorrect = (field: string): string => `Incorrect ${field}`;

const details = (found: RequestProblem | undefined): string | undefined =>
  found === undefined
    ? undefined
    : incorrect(found.field.replace(/^(?:requirement|app|web)\./, ""));

type Check = (body: Body) => string | undefined;

const start =
  (path: StartPath): Check =>
  body =>
    details(checkStartBody(path, body));

/** Checks an `/auth` request body. */
export const checkAuth: Check = start("/auth");

/** Checks a `/sign` request body. */
export const checkSign: Check = start("/sign");

/** Checks a `/phone/auth` request body. */
export const checkPhoneAuth: Check = start("/phone/auth");

/** Checks a `/phone/sign` request body. */
export const checkPhoneSign: Check = start("/phone/sign");

/** Checks a `/collect` or `/cancel` request body. */
export const checkOrderRef: Check = body =>
  typeof body.orderRef === "string" && body.orderRef !== ""
    ? undefined
    : incorrect("orderRef");

// The fields the endpoint requires, then the fields every order shares, then
// the payment endpoints' own rules, as for the other endpoints.
const payment =
  (path: PaymentPath & OrderPath): Check =>
  body =>
    details(
      checkPaymentRequired(path, body) ??
        checkOrderOptions(path, body) ??
        checkPaymentBody(path, body),
    );

/** Checks a `/payment` request body. */
export const checkPayment: Check = payment("/payment");

/** Checks a `/payment/bulk` request body. */
export const checkPaymentBulk: Check = payment("/payment/bulk");

/** Checks a `/phone/payment` request body. */
export const checkPhonePayment: Check = payment("/phone/payment");

/** Checks a `/phone/payment/bulk` request body. */
export const checkPhonePaymentBulk: Check = payment("/phone/payment/bulk");

/** Checks an `/other/payment` request body. */
export const checkOtherPayment: Check = payment("/other/payment");
