# Changelog

## 4.3.0

### Added

- `createBankIdClient({ baseUrl, timeoutMs?, allowInsecureHttp? })` for a server of your own that answers BankID's relying-party API, such as a proxy that holds the client certificate. The client adds `/rp/v6.0/` and the endpoint to `baseUrl`, whatever its path and trailing slash, and sends the same JSON requests over `http:` or `https:` with no certificate or credentials. Over `https:` it checks the server's certificate against the CAs Node.js trusts. It follows no redirects and never calls BankID itself. A status outside 200 to 299 that BankID's spec does not have, such as a gateway's 502 or 504 or a redirect, is the server's own when it comes without an `errorCode`: it fails as a `BankIdTransportError` with reason `invalidResponse` and the status. `BankIdTransportError.retryable` is true for a collect that got a 502 or 504 this way, so `watch` retries it within `maxConsecutiveRetries`; for every other transport error it is still false. Every `http:` base URL, `localhost` and other loopback addresses included, needs `allowInsecureHttp: true`, and throws a `TypeError` without it. The flag has no effect on `https:`. A `baseUrl` with a user name, password, query or fragment, even an empty one, or with an API version such as `/rp/v6.0` in its path, throws a `TypeError` that does not repeat the URL. The options type is `BankIdEndpointOptions`, in an overload of its own before the existing one, so `Parameters<typeof createBankIdClient>[0]` is still `BankIdClientOptions`. A further overload takes a value typed `BankIdClientOptions | BankIdEndpointOptions`. See [Your own server in front of BankID](README.md#your-own-server-in-front-of-bankid).

### Changed

- `baseUrl` cannot be combined with `environment`, `credentials`, `ca` or `transport`, and `allowInsecureHttp` is only used with `baseUrl`. `BankIdCredentialOptions` and `BankIdTransportOptions` have `baseUrl?: never` and `allowInsecureHttp?: never`, and the client throws a `TypeError` for an object that mixes them, where it used to ignore these unknown keys.

## 4.2.0

### Changed

- The fake in `bankid/testing` returns a `signature` in the structure of BankID's signature profile: `Signature > Object > bankIdSignedData`, with the order's text in `usrVisibleData` and `usrNonVisibleData`, a `srvInfo` with a nonce, and `clientInfo > funcId`. Code that reads the signed data out of a real signature can now be tested against the fake. It replaces the fake's own `<FakeSignature>` format, so a test that read `<userVisibleData>`, `<orderRef>` or `<personalNumber>` out of the fake's signature must change. The signature still decodes to text containing `fakeMarker`, now as the `KeyName` in `KeyInfo`. See [the signature](docs/testing.md#the-signature).

## 4.1.0

### Added

- Formatted text is checked before sending. When `userVisibleDataFormat` is `"simpleMarkdownV1"`, `auth`, `sign`, their phone forms, `payment`, `phone.payment` and `other.payment` refuse a `userVisibleData` that breaks BankID's Simple Markdown rules with a `TypeError` that gives the line and the rule, never the text. BankID's server accepts such text and the app then fails the order with `userCancel`.
- `checkSimpleMarkdown`, the same check as a function, and `escapeSimpleMarkdown`, which escapes a value for use in a formatted text.
- `startUrl` takes `rpref` on a desktop, a reference BankID puts in the resulting signature. It base64- and URL-encodes it and checks BankID's limit of 8 to 255 bytes.
- `StepUp`, the type of `requirement.stepUp`, and `SimpleMarkdownProblem`, what `checkSimpleMarkdown` returns.

### Changed

- `auth`, `sign`, `phone.auth` and `phone.sign` check the whole request before sending, as payments already did, with the rules the fake applies: the length of `userVisibleData`, `userNonVisibleData` and `returnUrl`, `userVisibleDataFormat`, `returnRisk`, `web` or `app` but not both and BankID's limits on their fields, and `requirement`. Payments now check `returnRisk`, `web`, `app`, `requirement` and `userVisibleDataFormat` too. A request that BankID would refuse with `invalidParameters` now throws a `TypeError` naming the field and the rule, and nothing is sent.
- `requirement.stepUp` is typed as `["mrtd"]`, or `mrtd` and `face` in either order, and the client refuses face alone and `stepUp` together with `requirement.mrtd`, as BankID's spec and extra control guide require. Code that passed any other value would have failed at BankID.
- The fake in `bankid/testing` runs the same rules as the client, so it is a little stricter than before: it refuses a `userVisibleData` that is not valid base64-encoded UTF-8, and a `stepUp` with repeated values. `userNonVisibleData` may hold any bytes, as BankID allows.

### Documentation

- Which payment features need BankID app 7.46: card payments and non-payment authentications do not. Who the payment endpoints are for, and that BankID does not keep the warnings you send.
- The same-device sample checks `completionData.device.ipAddress`, as BankID asks.
- An order shown both as a QR code and with "open on this device" should have a `returnUrl`.
- Extra control, and checking `completionData.stepUp`.
- Formatted text, `app.appIdentifier` and `web.referringDomain`, the collect window of an order nobody opened, that BankID has already verified signatures, `redirect=null` for native apps, and that the digital ID card API is not covered.

## 4.0.0

A rewrite for BankID's API version 6.0, built from BankID's OpenAPI spec 6.1.11 and guides. Nothing from 3.x is kept for compatibility: see [Migrating from 3.x](docs/migrating-from-v3.md).

### Breaking

- Node.js 22 or newer is required.
- `BankIdClient` (API 5.1, which BankID has shut down) and `BankIdClientV6` are replaced by `createBankIdClient({ environment, credentials })`.
- The environment is required. The test certificate is no longer a default; import `testCredentials` from `bankid/testing`.
- Certificates are passed as contents. A `pfx` or `ca` string is no longer read as a file path. A `pfx` string that looks like a path, or does not decode to a PKCS#12 file, fails with an error that says so, without echoing the string.
- `collect` and `cancel` take the order reference as a string.
- `authenticate` is renamed `auth`. `authenticateAndCollect`, `signAndCollect` and `awaitPendingCollect` are removed; use `watch`.
- `QrGenerator`, its cache and the `qrEnabled` and `qrOptions` options are removed; use `qrCode`.
- `BankIdError` and `RequestError` are replaced by `BankIdApiError` and `BankIdTransportError`. `BankIdErrorCode`, `BankIdMethod` and `REQUEST_FAILED_ERROR` are removed.
- A request without an IP address as `endUserIp` on `auth` or `sign`, or a `sign` without `userVisibleData`, throws a `TypeError` naming the field instead of an `Error`. A wrong `userVisibleDataFormat` is no longer refused before sending; BankID refuses it.
- The axios dependency is gone, and with it the client's `axios` property and `createAxiosInstance`.

### Added

- Every endpoint in the spec: `auth`, `sign`, `payment`, `payment.bulk`, `phone.auth`, `phone.sign`, `phone.payment`, `phone.payment.bulk`, `other.payment`, `collect` and `cancel`. Text fields are plain strings; the library encodes them.
- Request and response types derived from BankID's spec. `collect` returns a union on `status`. Hint codes, error codes and `completionData.risk` (`RiskLevel`, with the known levels in `KnownRiskLevel`) accept values BankID adds later. `hintCode` is optional on pending and failed results, as in the spec. A success response without the fields the spec requires, with an unknown collect `status`, with a `user.personalNumber` that is not 12 digits, or a collect result for another `orderRef` than the one asked for, throws a `BankIdTransportError` with reason `invalidResponse`.
- Payment requests are checked against the spec before they are sent, including the length of `returnUrl`. `auth` and `sign` check `endUserIp`, `phone.auth` and `phone.sign` check `callInitiator` and `personalNumber`, and `sign` and `phone.sign` a non-empty `userVisibleData`.
- `qrCode` for the animated QR code, and `createReturnUrl` and `verifyReturn` for the return URL nonce.
- `describe`, which gives BankID's recommended user message for a collect result or an error, including unknown codes. It takes anything with a `status` and an optional `hintCode`, so a `RelayedStatus` works too.
- `watch`, which collects every 2 seconds until the order is final. It retries `maintenance` up to `maxConsecutiveRetries` (default 5) times in a row, and decides whether a result is final before yielding it, so changing the result cannot keep it collecting.
- `retryable` on both error classes, true only for `maintenance`. Errors never hold request bodies or credentials. `BankIdTransportError.cause` keeps only allowlisted fields of the underlying error, each only when its value has an allowed form, such as an identifier for `code`, and never a string with a run of 10 or more digits. `BankIdApiError.errorCode` keeps BankID's code only when it is an identifier without such a run, and is `"unknown"` otherwise. `BankIdApiError.details` is BankID's own text, capped in length, with every run of 10 or more digits replaced by `[redacted]`, and `toJSON` leaves it out.
- A `transport` option for fakes, proxies and instrumentation, and a `timeoutMs` option.
- `createNodeTransport({ environment, credentials, ca })`, the built-in mutual TLS transport, exported from `bankid` (not `bankid/client`) so it can be wrapped for metrics, logging or a proxy and passed as `transport`. It takes no timeout; the client's `timeoutMs` aborts each request's signal. It refuses a path that is not in BankID's spec.
- `bankid/client` for browsers and React Native: `startUrl`, `describe` and the `RelayedStatus` types.
- `bankid/testing`: a fake BankID that follows the spec, with pluggable storage, and BankID's test certificate. Fakes in one process that share a store take turns on each order, even when one comes from the ES module build and the other from the CommonJS build. The fake's completion data always carries its marker and the user it was completed as.
- ES module and CommonJS builds, with types that work from TypeScript 4.9.
- No runtime dependencies.
