import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import {
  createServer as createHttpsServer,
  type Server as HttpsServer,
} from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { inspect, promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  expectTypeOf,
  it,
} from "vitest";
import {
  BankIdApiError,
  BankIdTransportError,
  createBankIdClient,
  type BankIdClient,
  type BankIdClientOptions,
  type BankIdEndpointOptions,
  type BankIdTransport,
  type BulkPayment,
  type Money,
} from "../src/index.ts";
import { apiRootFor, createTransportForUrl } from "../src/node-transport.ts";
import {
  createFakeBankId,
  testCredentials,
  type FakeBankId,
} from "../src/testing/index.ts";
import { createTlsFixtures, type TlsFixtures } from "./tls-fixtures.ts";

const execFileAsync = promisify(execFile);

interface Received {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

type Respond = (
  req: IncomingMessage,
  res: ServerResponse,
  body: string,
) => void | Promise<void>;

let server: HttpServer;
let origin: string;
let received: Received[] = [];
let respond: Respond | undefined;
let fake: FakeBankId;

const prefix = "/bankid";
const apiRoot = `${prefix}/rp/v6.0/`;

/** Answers as BankID would, from a fake behind `/bankid/rp/v6.0/`. */
const answerFromFake: Respond = async (req, res, body) => {
  const url = req.url ?? "";
  if (!url.startsWith(apiRoot)) {
    res.writeHead(404).end();
    return;
  }
  const response = await fake.transport({
    method: "POST",
    path: `/${url.slice(apiRoot.length)}` as never,
    body: JSON.parse(body) as Record<string, unknown>,
    signal: new AbortController().signal,
  });
  res.writeHead(response.status, { "Content-Type": "application/json" });
  res.end(
    typeof response.body === "string"
      ? response.body
      : JSON.stringify(response.body),
  );
};

beforeAll(async () => {
  server = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      received.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body,
      });
      void (respond ?? answerFromFake)(req, res, body);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await once(server, "close");
});

afterEach(() => {
  received = [];
  respond = undefined;
  fake = createFakeBankId();
});
fake = createFakeBankId();

// The test server speaks plain http, which needs allowInsecureHttp.
const client = (options: Partial<BankIdEndpointOptions> = {}): BankIdClient =>
  createBankIdClient({
    baseUrl: `${origin}${prefix}`,
    allowInsecureHttp: true,
    ...options,
  });

const money: Money = { amount: "100,00", currency: "SEK" };
const transfer: BulkPayment = {
  transactionType: "bankgiro",
  recipient: { name: "Example Utility", accountNumber: "5050-1055" },
  money,
  date: "2030-12-01",
  fromAccount: { accountNumber: "12312313" },
};
const bulk = { payments: [transfer], sums: [money] };

describe("createBankIdClient with baseUrl", () => {
  it("calls every endpoint below the base URL over HTTP", async () => {
    const bankid = client();
    const auth = await bankid.auth({ endUserIp: "192.0.2.1" });
    await fake.complete(auth.orderRef, { personalNumber: "190010101010" });
    const collected = await bankid.collect(auth.orderRef);
    expect(collected).toMatchObject({
      orderRef: auth.orderRef,
      status: "complete",
      completionData: { user: { personalNumber: "190010101010" } },
    });

    // Each order is cancelled before the next, which may have the same
    // personal number.
    const personalNumber = "190010101010";
    const starts: [string, () => Promise<{ orderRef: string }>][] = [
      [
        "sign",
        () => bankid.sign({ endUserIp: "192.0.2.1", userVisibleData: "x" }),
      ],
      [
        "payment",
        () =>
          bankid.payment({
            endUserIp: "192.0.2.1",
            userVisibleTransaction: {
              transactionType: "card",
              recipient: { name: "Example Shop" },
              money,
            },
          }),
      ],
      [
        "payment/bulk",
        () =>
          bankid.payment.bulk({
            endUserIp: "192.0.2.1",
            userVisibleTransactionBulk: bulk,
          }),
      ],
      [
        "phone/auth",
        () => bankid.phone.auth({ callInitiator: "RP", personalNumber }),
      ],
      [
        "phone/sign",
        () =>
          bankid.phone.sign({
            callInitiator: "user",
            personalNumber,
            userVisibleData: "x",
          }),
      ],
      [
        "phone/payment",
        () =>
          bankid.phone.payment({
            callInitiator: "user",
            personalNumber,
            userVisibleTransaction: {
              transactionType: "direct",
              recipient: { phoneNumber: "+46 70 123 45 67" },
              money,
            },
          }),
      ],
      [
        "phone/payment/bulk",
        () =>
          bankid.phone.payment.bulk({
            callInitiator: "RP",
            personalNumber,
            userVisibleTransactionBulk: bulk,
          }),
      ],
      [
        "other/payment",
        () =>
          bankid.other.payment({
            personalNumber,
            userVisibleTransaction: {
              transactionType: "npa",
              recipient: { name: "Example Bank" },
            },
          }),
      ],
    ];
    for (const [, start] of starts) {
      const { orderRef } = await start();
      expect(orderRef).toEqual(expect.any(String));
      await bankid.cancel(orderRef);
    }

    const watched = bankid.watch(
      (await bankid.auth({ endUserIp: "192.0.2.1" })).orderRef,
      { intervalMs: 1 },
    );
    const first = await watched.next();
    expect(first.value).toMatchObject({ status: "pending" });
    await watched.return();

    expect(received.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${apiRoot}auth`,
      `POST ${apiRoot}collect`,
      ...starts.flatMap(([path]) => [
        `POST ${apiRoot}${path}`,
        `POST ${apiRoot}cancel`,
      ]),
      `POST ${apiRoot}auth`,
      `POST ${apiRoot}collect`,
    ]);
  });

  it("sends JSON with the text fields encoded, as to BankID", async () => {
    await client().sign({ endUserIp: "192.0.2.1", userVisibleData: "Åsa" });
    const [request] = received;
    expect(request?.headers["content-type"]).toBe("application/json");
    expect(request?.headers["content-length"]).toBe(
      String(Buffer.byteLength(request?.body ?? "")),
    );
    expect(JSON.parse(request?.body ?? "")).toEqual({
      endUserIp: "192.0.2.1",
      userVisibleData: "w4VzYQ==",
    });
  });

  it("sends no credentials", async () => {
    await client().auth({ endUserIp: "192.0.2.1" });
    const headers = received[0]?.headers ?? {};
    expect(headers).not.toHaveProperty("authorization");
    expect(headers).not.toHaveProperty("cookie");
    expect(headers).not.toHaveProperty("proxy-authorization");
  });

  it("adds the API path and version once, whatever the base URL's path", async () => {
    const port = new URL(origin).port;
    const cases: [string | URL, string][] = [
      [origin, "/rp/v6.0/auth"],
      [`${origin}/`, "/rp/v6.0/auth"],
      [`${origin}/bankid`, "/bankid/rp/v6.0/auth"],
      [`${origin}/bankid/`, "/bankid/rp/v6.0/auth"],
      [`${origin}/bankid//`, "/bankid/rp/v6.0/auth"],
      [`${origin}/a/b/../bankid`, "/a/bankid/rp/v6.0/auth"],
      [`${origin}/rp`, "/rp/rp/v6.0/auth"],
      [`${origin}/v6.0`, "/v6.0/rp/v6.0/auth"],
      [`${origin}/rp/vault`, "/rp/vault/rp/v6.0/auth"],
      [new URL(`${origin}/bankid`), "/bankid/rp/v6.0/auth"],
      [`HTTP://127.0.0.1:${port}/BankID`, "/BankID/rp/v6.0/auth"],
    ];
    respond = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          orderRef: "ref",
          autoStartToken: "a",
          qrStartToken: "q",
          qrStartSecret: "s",
        }),
      );
    };
    for (const [baseUrl] of cases)
      await createBankIdClient({ baseUrl, allowInsecureHttp: true }).auth({
        endUserIp: "192.0.2.1",
      });
    expect(received.map(({ url }) => url)).toEqual(cases.map(([, url]) => url));
  });

  it.each([
    ["localhost", "http://localhost:8080", "http://localhost:8080"],
    ["localhost in capitals", "http://LOCALHOST/", "http://localhost"],
    ["a loopback address", "http://127.0.0.1:8080", "http://127.0.0.1:8080"],
    ["another 127.x.x.x address", "http://127.1.2.3/", "http://127.1.2.3"],
    ["127.0.0.1 written short", "http://127.1/", "http://127.0.0.1"],
    ["an IPv6 loopback address", "http://[::1]:8080/", "http://[::1]:8080"],
    ["::1 written long", "http://[0:0:0:0:0:0:0:1]/", "http://[::1]"],
    [
      "a service name on a container network",
      "http://bankid-proxy:8080/",
      "http://bankid-proxy:8080",
    ],
    ["a private IPv4 address", "http://10.0.0.5/", "http://10.0.0.5"],
    ["another private address", "http://192.168.1.10/", "http://192.168.1.10"],
    ["a public host", "http://example.com/", "http://example.com"],
    [
      "localhost with a trailing dot",
      "http://localhost./",
      "http://localhost.",
    ],
    [
      "an IPv4-mapped IPv6 address",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]",
    ],
    ["an unspecified address", "http://0.0.0.0/", "http://0.0.0.0"],
  ])(
    "refuses plain http to %s unless allowInsecureHttp is true",
    (_name, baseUrl, root) => {
      expect(apiRootFor(baseUrl)).toEqual({
        problem: "must be https: unless allowInsecureHttp is true",
      });
      for (const options of [
        { baseUrl },
        { baseUrl: new URL(baseUrl) },
        { baseUrl, allowInsecureHttp: false },
      ])
        expect(() => createBankIdClient(options)).toThrow(
          new TypeError(
            "createBankIdClient: baseUrl must be https: unless allowInsecureHttp is true",
          ),
        );
      expect(apiRootFor(baseUrl, { allowInsecureHttp: true })).toEqual({
        root: `${root}/rp/v6.0/`,
      });
      expect(() =>
        createBankIdClient({ baseUrl, allowInsecureHttp: true }),
      ).not.toThrow();
    },
  );

  it("calls a loopback server over plain http only with allowInsecureHttp", async () => {
    // The server's own address, as localhost could resolve to ::1 first.
    const baseUrl = `${origin}${prefix}`;
    expect(() => createBankIdClient({ baseUrl })).toThrow(
      "must be https: unless allowInsecureHttp is true",
    );
    const order = await createBankIdClient({
      baseUrl,
      allowInsecureHttp: true,
    }).auth({ endUserIp: "192.0.2.1" });
    expect(order.orderRef).toEqual(expect.any(String));
    expect(received.map(({ url }) => url)).toEqual([`${apiRoot}auth`]);
  });

  it("keeps a path on a container service name with allowInsecureHttp", () => {
    const baseUrl = "http://bankid-proxy:8080/bankid";
    expect(apiRootFor(baseUrl, { allowInsecureHttp: true })).toEqual({
      root: "http://bankid-proxy:8080/bankid/rp/v6.0/",
    });
  });

  it("takes https to any host, with or without allowInsecureHttp", () => {
    for (const allowInsecureHttp of [undefined, false, true])
      expect(() =>
        createBankIdClient({
          baseUrl: "https://bankid-proxy.example/",
          ...(allowInsecureHttp === undefined ? {} : { allowInsecureHttp }),
        }),
      ).not.toThrow();
  });

  it.each([["true"], [1], [null], [{}]])(
    "refuses allowInsecureHttp %j",
    allowInsecureHttp => {
      expect(() =>
        createBankIdClient({
          baseUrl: "http://bankid-proxy:8080/",
          allowInsecureHttp,
        } as never),
      ).toThrow(
        new TypeError(
          "createBankIdClient: allowInsecureHttp must be true or false",
        ),
      );
    },
  );

  it.each([[true], [false]])(
    "refuses allowInsecureHttp %j without a baseUrl",
    allowInsecureHttp => {
      const transport: BankIdTransport = async () => ({
        status: 200,
        body: "{}",
      });
      expect(() =>
        createBankIdClient({
          environment: "test",
          transport,
          allowInsecureHttp,
        } as never),
      ).toThrow(
        new TypeError(
          "createBankIdClient: allowInsecureHttp is only used with baseUrl",
        ),
      );
    },
  );

  it.each([
    ["not a string", 42, "must be an http: or https: URL"],
    ["empty", "", "must be an http: or https: URL"],
    ["relative", "/bankid", "must be an http: or https: URL"],
    ["another scheme", "ftp://example.com/", "must be an http: or https: URL"],
    ["a file URL", "file:///etc/hosts", "must be an http: or https: URL"],
    ["without slashes", "https:example.com", 'must start with "http://"'],
    ["user info", "https://user:secret@example.com/", "user name or password"],
    ["a user name", "https://user@example.com/", "user name or password"],
    ["an empty user info", "https://@example.com/", "user name or password"],
    ["an empty password", "https://:@example.com/", "user name or password"],
    ["a query", "https://example.com/?key=secret", "must not have a query"],
    ["an empty query", "https://example.com/?", "must not have a query"],
    ["a fragment", "https://example.com/#secret", "must not have a fragment"],
    ["an empty fragment", "https://example.com/#", "must not have a fragment"],
    [
      "an empty query in a URL object",
      new URL("https://example.com/bankid?"),
      "must not have a query",
    ],
    [
      "an empty fragment in a URL object",
      new URL("https://example.com/bankid#"),
      "must not have a fragment",
    ],
    ["a space", " https://example.com/", "spaces, control characters"],
    ["a tab", "https://exa\tmple.com/", "spaces, control characters"],
    ["a backslash", "https://example.com\\@evil/", "backslashes"],
    ["the API version", "https://example.com/rp/v6.0", '"/rp/v6.0"'],
    [
      "the API version and a slash",
      "https://example.com/rp/v6.0/",
      '"/rp/v6.0"',
    ],
    ["another API version", "https://example.com/x/RP/V5.1", '"/rp/v6.0"'],
    ["a major API version", "https://example.com/rp/v7//", '"/rp/v6.0"'],
    [
      "the API version and an endpoint",
      "https://example.com/bankid/rp/v6.0/auth",
      '"/rp/v6.0"',
    ],
    ["an encoded API version", "https://example.com/rp/v6%2E0", '"/rp/v6.0"'],
    ["an encoded API path", "https://example.com/%72p/v6.0/", '"/rp/v6.0"'],
    [
      "user info after extra slashes",
      "https:///user:secret@example.com/",
      "user name or password",
    ],
    ["no host after the slashes", "https:///example.com/", "must have a host"],
  ])("refuses a base URL with %s", (_name, baseUrl, problem) => {
    const create = () =>
      createBankIdClient({ baseUrl: baseUrl as string | URL });
    expect(create).toThrow(TypeError);
    expect(create).toThrow(problem);
    let message = "";
    try {
      create();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^createBankIdClient: baseUrl /);
    expect(message).not.toContain("secret");
    expect(message).not.toContain("example.com");
  });

  it.each([
    ["environment", { environment: "test" }],
    ["credentials", { credentials: testCredentials }],
    ["ca", { ca: "-----BEGIN CERTIFICATE-----" }],
    [
      "transport",
      { transport: (async () => ({}) as never) as BankIdTransport },
    ],
  ])("refuses baseUrl together with %s", (name, extra) => {
    expect(() =>
      createBankIdClient({ baseUrl: origin, ...extra } as never),
    ).toThrow(
      new TypeError(
        `createBankIdClient: baseUrl cannot be combined with ${name}`,
      ),
    );
  });

  it("names every option it cannot combine with baseUrl", () => {
    expect(() =>
      createBankIdClient({
        baseUrl: origin,
        environment: "test",
        credentials: testCredentials,
        ca: "",
        transport: async () => ({ status: 200, body: "" }),
      } as never),
    ).toThrow(
      "baseUrl cannot be combined with environment, credentials, ca, transport",
    );
  });

  it("takes a missing baseUrl as the other options", () => {
    const transport: BankIdTransport = async () => ({
      status: 200,
      body: "{}",
    });
    expect(() =>
      createBankIdClient({
        baseUrl: undefined,
        environment: "test",
        transport,
      } as never),
    ).not.toThrow();
    expect(() => createBankIdClient({ baseUrl: undefined } as never)).toThrow(
      'environment must be "production" or "test"',
    );
  });

  it("refuses a timeoutMs out of range", () => {
    for (const timeoutMs of [0, 1.5, 2_147_483_648, Number.NaN])
      expect(() => client({ timeoutMs })).toThrow(
        "createBankIdClient: timeoutMs must be a whole number from 1 to 2147483647",
      );
  });

  it("turns error statuses into BankIdApiError", async () => {
    respond = (_req, res) => {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          errorCode: "invalidParameters",
          details: "No such order",
        }),
      );
    };
    const error = await client()
      .collect("ref")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BankIdApiError);
    expect(error).toMatchObject({
      errorCode: "invalidParameters",
      details: "No such order",
      status: 400,
      path: "/collect",
    });

    respond = (_req, res) => {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ errorCode: "maintenance", details: "" }));
    };
    const maintenance = await client()
      .collect("ref")
      .catch((e: unknown) => e);
    expect(maintenance).toBeInstanceOf(BankIdApiError);
    expect(maintenance).toMatchObject({
      errorCode: "maintenance",
      status: 503,
      retryable: true,
    });

    // The code decides, not the status: a 404 with BankID's code is BankID's.
    respond = (_req, res) => {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ errorCode: "notFound", details: "" }));
    };
    const notFound = await client()
      .collect("ref")
      .catch((e: unknown) => e);
    expect(notFound).toBeInstanceOf(BankIdApiError);
    expect(notFound).toMatchObject({ errorCode: "notFound", status: 404 });
  });

  it.each<[number, string]>([
    [401, "unauthorized"],
    [403, "unauthorized"],
    [404, "notFound"],
    [405, "methodNotAllowed"],
    [408, "requestTimeout"],
    [415, "unsupportedMediaType"],
    [500, "internalError"],
    [503, "maintenance"],
  ])(
    "reads a %i without a body as BankID's %s, as BankID sends it",
    async (status, errorCode) => {
      respond = (_req, res) => {
        res.writeHead(status).end();
      };
      const error = await client()
        .collect("ref")
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BankIdApiError);
      expect(error).toMatchObject({
        errorCode,
        status,
        retryable: errorCode === "maintenance",
      });
    },
  );

  it.each<[number, string, string]>([
    [400, "", "text/plain"],
    [400, "{}", "application/json"],
    [409, '{"message":"upstream failed"}', "application/json"],
    [429, '{"errorCode":""}', "application/json"],
    [501, '{"errorCode":503}', "application/json"],
    [502, "Bad Gateway", "text/plain"],
    [502, '["errorCode"]', "application/json"],
    [504, "<html>Gateway Timeout</html>", "text/html"],
  ])(
    "reports a %i with body %j as the server's own, not BankID's",
    async (status, body, contentType) => {
      respond = (_req, res) => {
        res.writeHead(status, { "Content-Type": contentType });
        res.end(body);
      };
      const gateway = status === 502 || status === 504;
      for (const [call, retryable] of [
        [() => client().collect("ref"), gateway],
        // Never retryable: a start request may have reached BankID.
        [() => client().auth({ endUserIp: "192.0.2.1" }), false],
      ] as const) {
        received = [];
        const error = await call().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(BankIdTransportError);
        expect(error).toMatchObject({
          reason: "invalidResponse",
          status,
          retryable,
        });
        expect(received).toHaveLength(1);
      }
    },
  );

  it("does not follow a redirect", async () => {
    respond = (_req, res) => {
      res.writeHead(307, { Location: `${origin}/elsewhere/rp/v6.0/auth` });
      res.end();
    };
    const error = await client()
      .auth({ endUserIp: "192.0.2.1" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BankIdTransportError);
    expect(error).toMatchObject({ reason: "invalidResponse", status: 307 });
    expect(received).toHaveLength(1);
  });

  it("refuses a success response that is not BankID's JSON", async () => {
    respond = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html></html>");
    };
    const error = await client()
      .auth({ endUserIp: "192.0.2.1" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BankIdTransportError);
    expect(error).toMatchObject({ reason: "invalidResponse", status: 200 });
  });

  it("times out when the server does not answer", async () => {
    respond = () => {};
    const started = Date.now();
    const error = await client({ timeoutMs: 100 })
      .collect("ref")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BankIdTransportError);
    expect(error).toMatchObject({ reason: "timeout", path: "/collect" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("aborts an in-flight request when the signal fires", async () => {
    respond = () => {};
    const controller = new AbortController();
    const pending = client().collect("ref", { signal: controller.signal });
    while (received.length === 0) await new Promise(r => setTimeout(r, 5));
    controller.abort();
    const error = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BankIdTransportError);
    expect(error).toMatchObject({ reason: "aborted" });
  });

  it("reports a refused connection as a network error with Node's code", async () => {
    const closed = createHttpServer();
    closed.listen(0, "127.0.0.1");
    await once(closed, "listening");
    const { port } = closed.address() as AddressInfo;
    closed.close();
    await once(closed, "close");
    const error = await createBankIdClient({
      baseUrl: `http://127.0.0.1:${port}`,
      allowInsecureHttp: true,
    })
      .collect("ref")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BankIdTransportError);
    expect(error).toMatchObject({
      reason: "network",
      cause: { code: "ECONNREFUSED" },
    });
  });

  it("keeps request data out of errors", async () => {
    respond = (_req, res) => {
      res.socket?.destroy();
    };
    const personalNumber = "190010101010";
    const error = await client()
      .auth({ endUserIp: "192.0.2.1", requirement: { personalNumber } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BankIdTransportError);
    const text = `${JSON.stringify(error)} ${inspect(error, { depth: Infinity })}`;
    expect(text).not.toContain(personalNumber);
  });
});

describe("watch with baseUrl", () => {
  /** Answers each collect with the next status, then as BankID would. */
  const failCollects = (statuses: number[]): void => {
    const left = [...statuses];
    respond = (req, res, body) => {
      const status = req.url?.endsWith("/collect") ? left.shift() : undefined;
      if (status === undefined) return answerFromFake(req, res, body);
      res.writeHead(status, { "Content-Type": "text/html" });
      res.end("<html></html>");
    };
  };
  const collects = (): number =>
    received.filter(request => request.url.endsWith("/collect")).length;

  it("retries a collect its server answered with a 502, 503 or 504", async () => {
    const bankid = client();
    const { orderRef } = await bankid.auth({ endUserIp: "192.0.2.1" });
    await fake.complete(orderRef, { personalNumber: "190010101010" });
    failCollects([502, 504, 503]);

    const results = [];
    for await (const result of bankid.watch(orderRef, { intervalMs: 1 }))
      results.push(result.status);

    expect(results).toEqual(["complete"]);
    expect(collects()).toBe(4);
  });

  it("starts the count again after a collect that worked", async () => {
    const bankid = client();
    const { orderRef } = await bankid.auth({ endUserIp: "192.0.2.1" });
    // Two failures, a pending result, two more failures: never over 2 in a row.
    const left = [502, 504, 0, 502, 504];
    respond = async (req, res, body) => {
      const status = req.url?.endsWith("/collect") ? left.shift() : undefined;
      if (status === undefined && req.url?.endsWith("/collect"))
        await fake.complete(orderRef, { personalNumber: "190010101010" });
      if (status === undefined || status === 0)
        return answerFromFake(req, res, body);
      res.writeHead(status).end();
    };

    const results = [];
    for await (const result of bankid.watch(orderRef, {
      intervalMs: 1,
      maxConsecutiveRetries: 2,
    }))
      results.push(result.status);

    expect(results).toEqual(["pending", "complete"]);
  });

  it("throws the last one when they outlast maxConsecutiveRetries", async () => {
    const bankid = client();
    const { orderRef } = await bankid.auth({ endUserIp: "192.0.2.1" });
    failCollects([502, 502, 504, 502]);

    const error = await (async () => {
      for await (const _ of bankid.watch(orderRef, {
        intervalMs: 1,
        maxConsecutiveRetries: 2,
      }));
    })().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BankIdTransportError);
    expect(error).toMatchObject({ reason: "invalidResponse", status: 504 });
    expect(collects()).toBe(3);
  });

  it.each([301, 400, 401, 404, 500])(
    "does not retry a %i of the server's own",
    async status => {
      const bankid = client();
      const { orderRef } = await bankid.auth({ endUserIp: "192.0.2.1" });
      failCollects([status]);

      const error = await (async () => {
        for await (const _ of bankid.watch(orderRef, { intervalMs: 1 }));
      })().catch((e: unknown) => e);

      // A 301 or 400 is the server's own, the others BankID's by its spec.
      expect(error).toMatchObject({ status, retryable: false });
      expect(collects()).toBe(1);
    },
  );
});

describe("BankIdTransportError.retryable", () => {
  it("is true only for a collect that got a 502 or 504", () => {
    const retryable = (
      init: ConstructorParameters<typeof BankIdTransportError>[0],
    ): boolean => new BankIdTransportError(init).retryable;

    expect(
      retryable({ reason: "invalidResponse", path: "/collect", status: 502 }),
    ).toBe(true);
    expect(
      retryable({ reason: "invalidResponse", path: "/collect", status: 504 }),
    ).toBe(true);

    for (const path of ["/auth", "/sign", "/payment", "/cancel"] as const)
      expect(retryable({ reason: "invalidResponse", path, status: 502 })).toBe(
        false,
      );
    for (const status of [200, 301, 400, 500, 503, undefined])
      expect(
        retryable({
          reason: "invalidResponse",
          path: "/collect",
          ...(status === undefined ? {} : { status }),
        }),
      ).toBe(false);
    for (const reason of ["network", "timeout", "aborted"] as const)
      expect(retryable({ reason, path: "/collect", status: 502 })).toBe(false);
  });
});

describe("error statuses without baseUrl", () => {
  /** A custom transport that answers every request with one response. */
  const answering = (status: number, body: string) => {
    const sent: string[] = [];
    const bankid = createBankIdClient({
      environment: "test",
      transport: async request => {
        sent.push(request.path);
        return { status, body };
      },
    });
    return { bankid, sent };
  };

  it("still reads a status without an error code as BankID's", async () => {
    const notFound = await answering(404, "")
      .bankid.collect("ref")
      .catch((e: unknown) => e);
    expect(notFound).toBeInstanceOf(BankIdApiError);
    expect(notFound).toMatchObject({ errorCode: "notFound", status: 404 });

    const maintenance = await answering(503, "")
      .bankid.collect("ref")
      .catch((e: unknown) => e);
    expect(maintenance).toMatchObject({
      errorCode: "maintenance",
      retryable: true,
    });

    const badGateway = await answering(502, "Bad Gateway")
      .bankid.collect("ref")
      .catch((e: unknown) => e);
    expect(badGateway).toBeInstanceOf(BankIdApiError);
    expect(badGateway).toMatchObject({
      errorCode: "unknown",
      status: 502,
      retryable: false,
    });
  });

  it("does not retry a 502 in watch", async () => {
    const { bankid, sent } = answering(502, "Bad Gateway");
    const error = await (async () => {
      for await (const _ of bankid.watch("ref", { intervalMs: 1 }));
    })().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BankIdApiError);
    expect(sent).toEqual(["/collect"]);
  });
});

describe("createBankIdClient with an https baseUrl", () => {
  let tls: TlsFixtures;
  let secure: HttpsServer;
  let secureOrigin: string;
  const peers: { subject: unknown; url: string }[] = [];

  beforeAll(async () => {
    tls = createTlsFixtures();
    secure = createHttpsServer(
      {
        key: tls.serverKey,
        cert: tls.serverCert,
        ca: tls.caCert,
        // Asks for a client certificate, so one sent would be seen.
        requestCert: true,
        rejectUnauthorized: false,
      },
      (req, res) => {
        req.resume();
        req.on("end", () => {
          const certificate = (req.socket as TLSSocket).getPeerCertificate();
          peers.push({
            subject:
              Object.keys(certificate).length === 0
                ? undefined
                : certificate.subject,
            url: req.url ?? "",
          });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ orderRef: "ref", status: "pending" }));
        });
      },
    );
    secure.listen(0, "127.0.0.1");
    await once(secure, "listening");
    secureOrigin = `https://127.0.0.1:${(secure.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    secure.closeAllConnections();
    secure.close();
    await once(secure, "close");
  });

  afterEach(() => {
    peers.length = 0;
  });

  it("refuses a server whose certificate Node does not trust", async () => {
    const error = await createBankIdClient({
      baseUrl: `${secureOrigin}/bankid`,
    })
      .collect("ref")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BankIdTransportError);
    expect(error).toMatchObject({ reason: "network" });
    expect(peers).toHaveLength(0);
  });

  it("keeps verifying when NODE_TLS_REJECT_UNAUTHORIZED is 0", async () => {
    const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    try {
      const error = await createBankIdClient({ baseUrl: secureOrigin })
        .collect("ref")
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ reason: "network" });
      expect(peers).toHaveLength(0);
    } finally {
      if (previous === undefined)
        delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
    }
  });

  it("presents no client certificate to a server it trusts", async () => {
    const bankid = createBankIdClient({
      environment: "test",
      transport: createTransportForUrl({
        baseUrl: `${secureOrigin}/bankid/rp/v6.0/`,
        ca: tls.caCert,
      }),
    });
    expect(await bankid.collect("ref")).toEqual({
      orderRef: "ref",
      status: "pending",
    });
    expect(peers).toEqual([
      { subject: undefined, url: "/bankid/rp/v6.0/collect" },
    ]);
  });

  it("calls a server whose CA is trusted through NODE_EXTRA_CA_CERTS", async () => {
    // Node reads NODE_EXTRA_CA_CERTS only at startup, so the client runs in a
    // process of its own, through the public baseUrl option.
    const dir = mkdtempSync(join(tmpdir(), "bankid-extra-ca-"));
    try {
      const caFile = join(dir, "ca.pem");
      writeFileSync(caFile, tls.caCert);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_EXTRA_CA_CERTS: caFile,
        BANKID_ENTRY: new URL("../src/index.ts", import.meta.url).href,
        BANKID_BASE_URL: `${secureOrigin}/bankid`,
      };
      delete env.NODE_TLS_REJECT_UNAUTHORIZED;
      const child = [
        "const { createBankIdClient } = await import(process.env.BANKID_ENTRY);",
        "const bankid = createBankIdClient({ baseUrl: process.env.BANKID_BASE_URL });",
        'process.stdout.write(JSON.stringify(await bankid.collect("ref")));',
      ].join("\n");
      // Node 22 before 22.18 strips TypeScript types only when asked.
      const stripTypes = process.features.typescript
        ? []
        : ["--experimental-strip-types"];
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          ...stripTypes,
          "--no-warnings",
          "--input-type=module",
          "--eval",
          child,
        ],
        { env, timeout: 20_000 },
      );
      expect(JSON.parse(stdout)).toEqual({
        orderRef: "ref",
        status: "pending",
      });
      expect(peers).toEqual([
        { subject: undefined, url: "/bankid/rp/v6.0/collect" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the endpoint types", () => {
  it("takes baseUrl alone, with an optional timeoutMs", () => {
    expectTypeOf(
      createBankIdClient({ baseUrl: "https://example.com" }),
    ).toEqualTypeOf<BankIdClient>();
    expectTypeOf(
      createBankIdClient({
        baseUrl: new URL("https://example.com"),
        timeoutMs: 5000,
      }),
    ).toEqualTypeOf<BankIdClient>();
  });

  it("refuses baseUrl with any of the other options", () => {
    const transport: BankIdTransport = async () => ({ status: 200, body: "" });
    const withBaseUrl = {
      environment: "test" as const,
      transport,
      baseUrl: origin,
    };
    const allowInsecureHttp = true;
    // Compiled, never run: each call is refused at runtime too.
    const typeOnly = () => [
      // @ts-expect-error no environment with a baseUrl
      createBankIdClient({ baseUrl: origin, environment: "test" }),
      // @ts-expect-error no credentials with a baseUrl
      createBankIdClient({ baseUrl: origin, credentials: testCredentials }),
      // @ts-expect-error no ca with a baseUrl
      createBankIdClient({ baseUrl: origin, ca: "pem" }),
      // @ts-expect-error no transport with a baseUrl
      createBankIdClient({ baseUrl: origin, transport }),
      // @ts-expect-error no baseUrl with a transport
      createBankIdClient({ environment: "test", transport, baseUrl: origin }),
      // @ts-expect-error not even when the object is not a literal
      createBankIdClient(withBaseUrl),
      // @ts-expect-error allowInsecureHttp only with a baseUrl
      createBankIdClient({ environment: "test", transport, allowInsecureHttp }),
      createBankIdClient({
        environment: "test",
        credentials: testCredentials,
        // @ts-expect-error allowInsecureHttp only with a baseUrl
        allowInsecureHttp: false,
      }),
      // @ts-expect-error allowInsecureHttp is true or false
      createBankIdClient({ baseUrl: origin, allowInsecureHttp: "true" }),
    ];
    expect(typeOnly).toBeTypeOf("function");
    expect(() => createBankIdClient(withBaseUrl as never)).toThrow(TypeError);
  });

  it("takes options typed as either kind", () => {
    const transport: BankIdTransport = async () => ({ status: 200, body: "" });
    const fromConfig = (
      useEndpoint: boolean,
    ): BankIdClientOptions | BankIdEndpointOptions =>
      useEndpoint
        ? { baseUrl: "http://bankid-proxy:8080/", allowInsecureHttp: true }
        : { environment: "test", transport };
    expectTypeOf(
      createBankIdClient(fromConfig(true)),
    ).toEqualTypeOf<BankIdClient>();
    expect(() => createBankIdClient(fromConfig(true))).not.toThrow();
    expect(() => createBankIdClient(fromConfig(false))).not.toThrow();
    const typeOnly = (options: BankIdClientOptions | BankIdEndpointOptions) => [
      // @ts-expect-error a wrapper typed with Parameters takes one kind only
      ((wrapped: Parameters<typeof createBankIdClient>[0]) => wrapped)(options),
      // @ts-expect-error mixed options are still refused
      createBankIdClient({ ...options, baseUrl: origin, environment: "test" }),
    ];
    expect(typeOnly).toBeTypeOf("function");
  });

  it("keeps BankIdClientOptions as the last overload, for wrappers", () => {
    expectTypeOf<
      Parameters<typeof createBankIdClient>[0]
    >().toEqualTypeOf<BankIdClientOptions>();
    expectTypeOf<
      ReturnType<typeof createBankIdClient>
    >().toEqualTypeOf<BankIdClient>();
    const wrap = (options: BankIdClientOptions) => createBankIdClient(options);
    expectTypeOf(wrap).returns.toEqualTypeOf<BankIdClient>();
    expectTypeOf<BankIdEndpointOptions>().not.toMatchTypeOf<BankIdClientOptions>();
  });
});
