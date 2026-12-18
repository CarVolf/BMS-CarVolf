/*
 * The slice of OpenAPI 3.1 this app's spec uses. Kept loose on purpose (schemas are plain JSON
 * Schema objects): the spec is data, checked against the route files by
 * tests/guardrails/openapi-routes.test.ts, not a type system of its own.
 */

export type Schema = Record<string, unknown>;

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

export type Parameter = {
  name: string;
  in: "path" | "query" | "header";
  required?: boolean;
  description?: string;
  schema: Schema;
};

export type Response = { $ref: string } | { description: string; headers?: Record<string, unknown>; content?: Record<string, { schema: Schema }> };

export type Operation = {
  tags: string[];
  summary: string;
  description?: string;
  operationId: string;
  security?: Record<string, string[]>[];
  parameters?: (Parameter | { $ref: string })[];
  requestBody?: { required?: boolean; description?: string; content: Record<string, { schema: Schema }> };
  responses: Record<string, Response>;
};

export type PathItem = Partial<Record<HttpMethod, Operation>>;
export type Paths = Record<string, PathItem>;
