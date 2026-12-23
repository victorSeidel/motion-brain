/** Reused by the Fastify/Pino server. Never log auth frames or raw request bodies. */
export const logRedactionPaths = [
  "req.headers.authorization",
  "req.headers.cookie",
  "body.token",
  "body.hostToken",
  "body.controllerToken",
  "body.password",
];
