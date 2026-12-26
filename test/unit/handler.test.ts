import { createHash } from "node:crypto"
import { ApolloServer, HeaderMap } from "@apollo/server"
import { GraphQLError } from "graphql"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { describe, expect, it, vi } from "vite-plus/test"
import { createHonoHandler, startServerAndCreateHonoHandler } from "../../src/index.ts"
import type { HonoContextFunctionArgument } from "../../src/index.ts"

type AppEnv = { Variables: { user: string } }

const typeDefs = `#graphql
  type Query {
    hello: String!
    user: String!
  }
`

const resolvers = {
  Query: {
    hello: () => "world",
    user: () => "anonymous",
  },
}

const userResolvers = {
  Query: {
    hello: () => "world",
    user: (_: unknown, __: unknown, context: { user: string }) => context.user,
  },
}

const post = (query: string, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify({ query }),
})

describe("startServerAndCreateHonoHandler", () => {
  it("answers a query", async () => {
    const app = new Hono()
    app.post(
      "/api/graphql",
      startServerAndCreateHonoHandler(new ApolloServer({ typeDefs, resolvers })),
    )

    const res = await app.request("/api/graphql", post("{ hello }"))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { hello: "world" } })
  })

  it("builds the context from the Hono context", async () => {
    const app = new Hono<AppEnv>()
    app.use(async (c, next) => {
      c.set("user", c.req.header("x-user") ?? "anonymous")
      await next()
    })
    app.post(
      "/api/graphql",
      startServerAndCreateHonoHandler(
        new ApolloServer<{ user: string }>({ typeDefs, resolvers: userResolvers }),
        {
          context: async ({ c }: HonoContextFunctionArgument<AppEnv>) => ({ user: c.get("user") }),
        },
      ),
    )

    const res = await app.request("/api/graphql", post("{ user }", { "x-user": "conao3" }))

    expect(await res.json()).toEqual({ data: { user: "conao3" } })
  })

  it("keeps headers set by Hono middleware", async () => {
    const app = new Hono()
    app.use(cors({ origin: "https://example.test" }))
    app.post(
      "/api/graphql",
      startServerAndCreateHonoHandler(new ApolloServer({ typeDefs, resolvers })),
    )

    const res = await app.request(
      "/api/graphql",
      post("{ hello }", { origin: "https://example.test" }),
    )

    expect(res.headers.get("access-control-allow-origin")).toBe("https://example.test")
    expect(res.headers.get("content-type")).toMatch(/^application\/json/)
  })

  it("answers a GET query", async () => {
    const app = new Hono()
    app.get(
      "/api/graphql",
      startServerAndCreateHonoHandler(new ApolloServer({ typeDefs, resolvers })),
    )

    const res = await app.request("/api/graphql?query=%7B%20hello%20%7D", {
      headers: { "apollo-require-preflight": "true" },
    })

    expect(await res.json()).toEqual({ data: { hello: "world" } })
  })

  it("rejects malformed JSON with 400", async () => {
    const app = new Hono()
    app.post(
      "/api/graphql",
      startServerAndCreateHonoHandler(new ApolloServer({ typeDefs, resolvers })),
    )

    const res = await app.request("/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    })

    expect(res.status).toBe(400)
    expect(await res.text()).toBe("Invalid JSON request body")
  })
})

// Transport coverage uses only in-process Hono requests.
function makeApp() {
  const app = new Hono()
  app.all(
    "/api/graphql",
    startServerAndCreateHonoHandler(new ApolloServer({ typeDefs, resolvers })),
  )
  return app
}

describe("HTTP transport", () => {
  it("preserves GET parameters for automatic persisted queries", async () => {
    const app = makeApp()
    const query = "{ hello }"
    const persistedQuery = {
      version: 1,
      sha256Hash: createHash("sha256").update(query).digest("hex"),
    }
    const search = new URLSearchParams({ query, extensions: JSON.stringify({ persistedQuery }) })
    const init = { headers: { "apollo-require-preflight": "true" } }

    const registered = await app.request(`/api/graphql?${search}`, init)
    expect(await registered.json()).toEqual({ data: { hello: "world" } })

    search.delete("query")
    const cached = await app.request(`/api/graphql?${search}`, init)
    expect(cached.status).toBe(200)
    expect(await cached.json()).toEqual({ data: { hello: "world" } })
  })

  it("leaves repeated GET parameters for Apollo to reject", async () => {
    const res = await makeApp().request("/api/graphql?query=%7Bhello%7D&query=%7Buser%7D", {
      headers: { "apollo-require-preflight": "true" },
    })

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      errors: [{ message: expect.stringContaining("query") }],
    })
  })

  it.each(["Application/JSON; charset=utf-8", "application/graphql+json; charset=utf-8"])(
    "reads a JSON body with media type %s",
    async (contentType) => {
      const res = await makeApp().request(
        "/api/graphql",
        post("{ hello }", { "content-type": contentType }),
      )

      expect(await res.json()).toEqual({ data: { hello: "world" } })
    },
  )

  it.each(["text/plain", "not-a-media-type+json"])(
    "does not consume a POST with content type %s",
    async (contentType) => {
      const request = new Request(
        "http://localhost/api/graphql",
        post("{ hello }", { "content-type": contentType, "apollo-require-preflight": "true" }),
      )

      const res = await makeApp().request(request)

      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({
        errors: [{ message: expect.stringContaining("POST body") }],
      })
      expect(request.bodyUsed).toBe(false)
    },
  )

  it("lets Apollo handle an empty JSON body", async () => {
    const res = await makeApp().request("/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
    })

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      errors: [{ message: expect.stringContaining("POST body") }],
    })
  })

  it("leaves an unsupported method and its unconsumed body to Apollo", async () => {
    const request = new Request("http://localhost/api/graphql", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: "{",
    })

    const res = await makeApp().request(request)

    expect(res.status).toBe(405)
    expect(res.headers.get("allow")).toBe("GET, POST")
    expect(request.bodyUsed).toBe(false)
  })

  it("keeps both values of a repeated Accept header", async () => {
    const headers = new Headers({ "content-type": "application/json" })
    headers.append("accept", "text/plain")
    headers.append("accept", "application/graphql-response+json")

    const res = await makeApp().request("/api/graphql", {
      method: "POST",
      headers,
      body: JSON.stringify({ query: "{ hello }" }),
    })

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toMatch(/^application\/graphql-response\+json/)
  })

  it("reuses the JSON body read by Hono middleware", async () => {
    const app = new Hono()
    app.use(async (c, next) => {
      expect(await c.req.json()).toEqual({ query: "{ hello }" })
      await next()
    })
    app.post(
      "/api/graphql",
      startServerAndCreateHonoHandler(new ApolloServer({ typeDefs, resolvers })),
    )

    const res = await app.request("/api/graphql", post("{ hello }"))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { hello: "world" } })
  })

  it.each([204, 205, 304])("forwards Apollo status %i without a response body", async (status) => {
    const server = new ApolloServer({
      typeDefs,
      resolvers,
      plugins: [
        {
          async requestDidStart() {
            return {
              async willSendResponse({ response }) {
                response.http.status = status
                response.http.headers.set("x-apollo-test", "set")
              },
            }
          },
        },
      ],
    })
    const app = new Hono()
    app.post("/api/graphql", startServerAndCreateHonoHandler(server))

    const res = await app.request("/api/graphql", post("{ hello }"))

    expect(res.status).toBe(status)
    expect(res.headers.get("x-apollo-test")).toBe("set")
    expect(res.body).toBeNull()
  })

  it("appends Apollo's cookie alongside the cookies set by Hono", async () => {
    const server = new ApolloServer({
      typeDefs,
      resolvers,
      plugins: [
        {
          async requestDidStart() {
            return {
              async willSendResponse({ response }) {
                response.http.headers.set(
                  "set-cookie",
                  "apollo=3; Expires=Thu, 01 Jan 2032 00:00:00 GMT",
                )
              },
            }
          },
        },
      ],
    })
    const app = new Hono()
    app.use(cors())
    app.use(async (c, next) => {
      c.header("set-cookie", "first=1")
      c.header("set-cookie", "second=2", { append: true })
      await next()
    })
    app.post("/api/graphql", startServerAndCreateHonoHandler(server))

    const res = await app.request("/api/graphql", post("{ hello }"))

    expect(res.headers.getSetCookie()).toEqual([
      "first=1",
      "second=2",
      "apollo=3; Expires=Thu, 01 Jan 2032 00:00:00 GMT",
    ])
  })

  it.each([
    { source: "a header set before the handler", useCors: false, expected: ["X-Tenant", "Accept"] },
    { source: "hono/cors", useCors: true, expected: ["X-Tenant", "Accept", "Origin"] },
  ])("merges Vary from Apollo with $source", async ({ useCors, expected }) => {
    const server = new ApolloServer({
      typeDefs,
      resolvers,
      plugins: [
        {
          async requestDidStart() {
            return {
              async willSendResponse({ response }) {
                response.http.headers.set("vary", "Accept")
              },
            }
          },
        },
      ],
    })
    const app = new Hono()
    if (useCors) {
      app.use(cors({ origin: ["https://example.test"] }))
    }
    app.use(async (c, next) => {
      c.header("vary", "X-Tenant")
      await next()
    })
    app.post("/api/graphql", startServerAndCreateHonoHandler(server))

    const res = await app.request(
      "/api/graphql",
      post("{ hello }", { origin: "https://example.test" }),
    )

    expect(res.status).toBe(200)
    expect(new Set(res.headers.get("vary")?.split(/,\s*/))).toEqual(new Set(expected))
  })

  it("errors the response body when Apollo's iterator fails", async () => {
    const server = new ApolloServer({ typeDefs, resolvers })
    vi.spyOn(server, "executeHTTPGraphQLRequest").mockResolvedValueOnce({
      headers: new HeaderMap([["content-type", "multipart/mixed"]]),
      body: {
        kind: "chunked",
        asyncIterator: (async function* () {
          yield "first"
          throw new Error("Stream failed")
        })(),
      },
    })
    const app = new Hono()
    app.post("/api/graphql", startServerAndCreateHonoHandler(server))

    const res = await app.request("/api/graphql", post("{ hello }"))

    await expect(res.text()).rejects.toThrow("Stream failed")
  })

  it.each(["null", "1", '"text"', "[]"])("lets Apollo reject the JSON body %s", async (body) => {
    const res = await makeApp().request("/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    })

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ errors: [{ extensions: { code: "BAD_REQUEST" } }] })
  })

  it("preserves error status and headers from Apollo when context creation fails", async () => {
    const app = new Hono()
    app.use(async (c, next) => {
      c.header("x-hono-test", "set")
      await next()
    })
    app.post(
      "/api/graphql",
      startServerAndCreateHonoHandler(
        new ApolloServer({
          typeDefs,
          resolvers,
          includeStacktraceInErrorResponses: false,
        }),
        {
          context: async () => {
            throw new GraphQLError("Context unavailable", {
              extensions: {
                http: { status: 403, headers: new HeaderMap([["x-context", "blocked"]]) },
              },
            })
          },
        },
      ),
    )

    const res = await app.request("/api/graphql", post("{ hello }"))

    expect(res.status).toBe(403)
    expect(res.headers.get("x-context")).toBe("blocked")
    expect(res.headers.get("x-hono-test")).toBe("set")
    expect(await res.json()).toMatchObject({
      errors: [{ message: expect.stringContaining("Context unavailable") }],
    })
  })

  it("pulls a streamed response on demand and closes the iterator on cancellation", async () => {
    const server = new ApolloServer({ typeDefs, resolvers })
    const close = vi.fn()
    const chunks = (async function* () {
      try {
        yield "héllo"
        yield "world"
      } finally {
        close()
      }
    })()
    const next = vi.spyOn(chunks, "next")
    vi.spyOn(server, "executeHTTPGraphQLRequest").mockResolvedValueOnce({
      status: 202,
      headers: new HeaderMap([["content-type", "multipart/mixed"]]),
      body: { kind: "chunked", asyncIterator: chunks },
    })
    const app = new Hono()
    app.post("/api/graphql", startServerAndCreateHonoHandler(server))

    const response = await app.request("/api/graphql", post("{ hello }"))
    expect(response.status).toBe(202)
    expect(response.headers.get("content-type")).toBe("multipart/mixed")
    expect(next).not.toHaveBeenCalled()

    const reader = response.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    expect(new TextDecoder().decode(first.value)).toBe("héllo")

    await reader.cancel()
    // Closing issues the second read that Apollo's generator needs before return().
    expect(next).toHaveBeenCalledTimes(2)
    expect(close).toHaveBeenCalledOnce()
  })
})

function makeStreamApp(status?: number) {
  const close = vi.fn()
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  const server = new ApolloServer({
    typeDefs: `#graphql
      directive @stream(if: Boolean! = true, label: String, initialCount: Int! = 0) on FIELD
      type Query {
        items: [String]
      }
    `,
    resolvers: {
      Query: {
        items: async function* () {
          try {
            yield "initial"
            await released
            while (true) {
              yield "subsequent"
              await new Promise((resolve) => setTimeout(resolve, 1))
            }
          } finally {
            close()
          }
        },
      },
    },
    plugins: [
      {
        async requestDidStart() {
          return {
            async willSendResponse({ response }) {
              response.http.status = status
            },
          }
        },
      },
    ],
  })
  const app = new Hono()
  app.post("/api/graphql", startServerAndCreateHonoHandler(server))
  const send = async () =>
    app.request(
      "/api/graphql",
      post("{ items @stream(initialCount: 1) }", {
        accept: "multipart/mixed; incrementalSpec=v0.2",
      }),
    )
  return { close, release, send }
}

describe("incremental delivery", () => {
  it.each([0, 1, 2, 3])("closes the resolver when canceled after %i reads", async (reads) => {
    const { close, release, send } = makeStreamApp()
    release()
    const res = await send()
    expect(res.headers.get("content-type")).toMatch(/^multipart\/mixed/)

    const reader = res.body!.getReader()
    for (let count = 0; count < reads; count += 1) {
      expect((await reader.read()).done).toBe(false)
    }
    expect(close).not.toHaveBeenCalled()

    await reader.cancel()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
  })

  it.each([204, 205, 304])(
    "closes the resolver for status %i without delaying the response",
    async (status) => {
      const { close, release, send } = makeStreamApp(status)

      const res = await send()
      expect(res.status).toBe(status)
      expect(res.body).toBeNull()
      expect(close).not.toHaveBeenCalled()

      release()
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    },
  )
})

describe("createHonoHandler", () => {
  it("fails synchronously if the server has not been started", () => {
    const server = new ApolloServer({ typeDefs, resolvers })

    expect(() => createHonoHandler(server)).toThrow(/start\(\)/)
  })

  it("mounts multiple handlers on a manually started server with typed contexts", async () => {
    const server = new ApolloServer<{ user: string }>({ typeDefs, resolvers: userResolvers })
    await server.start()
    try {
      const app = new Hono<AppEnv>()
      app.use(async (c, next) => {
        c.set("user", "typed")
        await next()
      })
      app.post(
        "/first",
        createHonoHandler(server, {
          context: async ({ c }: HonoContextFunctionArgument<AppEnv>) => ({ user: c.get("user") }),
        }),
      )
      app.post(
        "/second",
        createHonoHandler(server, {
          context: async ({ c }: HonoContextFunctionArgument<AppEnv>) => ({
            user: c.get("user") + " again",
          }),
        }),
      )

      const first = await app.request("/first", post("{ user }"))
      const second = await app.request("/second", post("{ user }"))
      expect(await first.json()).toEqual({ data: { user: "typed" } })
      expect(await second.json()).toEqual({ data: { user: "typed again" } })
    } finally {
      await server.stop()
    }
  })
})
