import type { FastifyInstance } from "fastify";
const jsonValue = {};
const error = {
  type: "object",
  required: ["success", "error"],
  properties: {
    success: { type: "boolean", const: false },
    error: {
      type: "object",
      required: ["code", "message", "requestId"],
      properties: {
        code: { type: "string" },
        message: { type: "string" },
        requestId: { type: "string" },
      },
    },
  },
};
const session = {
  type: "object",
  required: [
    "sessionId",
    "pairingCode",
    "status",
    "expiresAt",
    "gameId",
    "gameName",
    "protocolVersion",
    "maxControllers",
    "connectedControllerCount",
    "hostConnected",
  ],
  properties: {
    sessionId: { type: "string" },
    pairingCode: { type: "string", pattern: "^[A-HJ-NP-Z2-9]{6}$" },
    status: {
      type: "string",
      enum: [
        "waiting_for_host",
        "waiting_for_controller",
        "connected",
        "active",
        "paused",
        "disconnected",
        "expired",
        "closed",
      ],
    },
    gameId: { type: "string" },
    gameName: { type: "string" },
    protocolVersion: { type: "string", const: "1.0" },
    createdAt: { type: "string", format: "date-time" },
    expiresAt: { type: "string", format: "date-time" },
    lastActivityAt: { type: "string", format: "date-time" },
    maxControllers: { type: "integer", minimum: 1, maximum: 4 },
    connectedControllerCount: { type: "integer" },
    hostConnected: { type: "boolean" },
    metadata: { type: "object", additionalProperties: true },
  },
};
const envelope = (data: unknown) => ({
  type: "object",
  required: ["success", "data"],
  properties: { success: { type: "boolean", const: true }, data },
});
export function describeRoutes(app: FastifyInstance) {
  app.addHook("onRoute", (route) => {
    if (
      !route.url.startsWith("/api/v1/") &&
      !["/health", "/ready"].includes(route.url)
    )
      return;
    const schema = (route.schema ??= {});
    const params = [...route.url.matchAll(/:([A-Za-z]+)/g)].map((x) => x[1]);
    if (params.length)
      schema.params = {
        type: "object",
        required: params,
        properties: Object.fromEntries(
          params.map((p) => [
            p,
            {
              type: "string",
              minLength: 1,
              maxLength: 80,
              pattern: "^[A-Za-z0-9_-]+$",
            },
          ]),
        ),
      };
    let data: unknown = jsonValue;
    let status = 200;
    if (route.url === "/api/v1/sessions" && route.method === "POST") {
      status = 201;
      data = {
        ...session,
        properties: {
          ...session.properties,
          hostToken: {
            type: "string",
            description: "Returned once; keep private.",
          },
          controllerUrl: { type: "string", format: "uri" },
          websocketUrl: { type: "string", format: "uri" },
        },
        required: [
          ...session.required,
          "hostToken",
          "controllerUrl",
          "websocketUrl",
        ],
      };
    } else if (route.url === "/api/v1/controllers/pair")
      data = {
        type: "object",
        required: [
          "sessionId",
          "controllerId",
          "controllerToken",
          "websocketUrl",
          "status",
        ],
        properties: {
          sessionId: { type: "string" },
          controllerId: { type: "string" },
          controllerToken: { type: "string" },
          websocketUrl: { type: "string", format: "uri" },
          status: { type: "string", const: "paired" },
        },
      };
    else if (
      route.url === "/api/v1/sessions/:sessionId" ||
      route.url.endsWith("/refresh")
    )
      data = session;
    const response: Record<number, unknown> = {
      ...(schema.response as Record<number, unknown> | undefined),
      [status]: envelope(data),
      400: error,
      401: error,
      403: error,
      404: error,
      409: error,
      410: error,
      413: error,
      429: error,
      500: error,
      503: error,
    };
    if (route.url.endsWith("/stream")) delete response[200];
    schema.response = response;
  });
}
