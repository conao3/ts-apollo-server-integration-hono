<p align="center"><img src="docs/assets/banner.png" alt="apollo-server-integration-hono: Apollo Server integration for Hono" width="880"></p>
<p align="center"><strong>Serve Apollo Server 5 and 6 from a Hono app, with streamed incremental delivery</strong></p>
<p align="center"><a href="https://www.npmjs.com/package/@conao3/apollo-server-integration-hono"><img src="https://img.shields.io/npm/v/@conao3/apollo-server-integration-hono" alt="npm version"></a> <a href="https://github.com/conao3/ts-apollo-server-integration-hono/actions/workflows/ci.yml"><img src="https://github.com/conao3/ts-apollo-server-integration-hono/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a> <a href="LICENSE"><img src="https://img.shields.io/github/license/conao3/ts-apollo-server-integration-hono" alt="License: Apache-2.0"></a> <a href="https://github.com/conao3/ts-apollo-server-integration-hono/stargazers"><img src="https://img.shields.io/github/stars/conao3/ts-apollo-server-integration-hono?style=flat" alt="GitHub stars"></a></p>
<p align="center"><a href="#quick-start">Quick start</a> | <a href="#api">API</a> | <a href="#behavior">Behavior</a> | <a href="#license">License</a></p>
<h1>apollo-server-integration-hono</h1>

Serving Apollo Server from Hono requires bridging Fetch API requests, keeping Hono middleware headers intact, and streaming `multipart/mixed` responses for `@defer` and `@stream` without leaking async iterators when clients disconnect. `@conao3/apollo-server-integration-hono` (v0.2.0, Node >=20) integrates Apollo Server 5 and 6 with Hono 4 and 5 and passes the official `@apollo/server-integration-testsuite`.

## Quick start

Install the package alongside Apollo Server and Hono:

```bash
npm install @conao3/apollo-server-integration-hono @apollo/server hono
```

Mount Apollo Server on a Hono route:

```ts
import { ApolloServer } from "@apollo/server"
import { Hono } from "hono"
import { startServerAndCreateHonoHandler } from "@conao3/apollo-server-integration-hono"

const server = new ApolloServer({
  typeDefs: `type Query { hello: String! }`,
  resolvers: { Query: { hello: () => "world" } },
})

const app = new Hono()
app.all("/graphql", startServerAndCreateHonoHandler(server))

export default app
```

Send a GraphQL request:

```bash
curl -s http://localhost:3000/graphql \
  -H "content-type: application/json" \
  -d '{"query":"{ hello }"}'
```

Response:

```json
{ "data": { "hello": "world" } }
```

## API

| Export                                              | Description                                                                                  |
| :-------------------------------------------------- | :------------------------------------------------------------------------------------------- |
| `startServerAndCreateHonoHandler(server, options?)` | Starts Apollo Server automatically and returns a Hono handler (do not call `server.start()`) |
| `createHonoHandler(server, options?)`               | Mounts an already-started Apollo Server so your application controls startup and shutdown    |
| `HonoContextFunctionArgument`                       | TypeScript type for the argument passed to the `context` option                              |

Use `createHonoHandler` when you manage `server.start()` and graceful shutdown yourself:

```ts
import {
  createHonoHandler,
  type HonoContextFunctionArgument,
} from "@conao3/apollo-server-integration-hono"

await server.start()

app.all(
  "/graphql",
  createHonoHandler(server, {
    context: async ({ c }: HonoContextFunctionArgument) => ({
      auth: c.req.header("authorization") ?? null,
    }),
  }),
)
```

## Behavior

- **Integration test suite**: Passes the official `@apollo/server-integration-testsuite` across Apollo Server 5 and 6 with Hono 4 and 5.
- **Streamed incremental delivery**: Streams `multipart/mixed` responses for `@defer` and `@stream` and closes Apollo's iterator if the client cancels the stream.
- **Middleware header preservation**: Keeps headers set by upstream Hono middleware and appends Apollo `Set-Cookie` and `Vary` headers.
- **Shared request body parsing**: Reads parsed JSON and text bodies through `c.req.json()` and `c.req.text()` so upstream middleware and GraphQL handlers stay compatible.
- **GET persisted queries**: Handles GraphQL `GET` requests for persisted queries out of the box.

## License

Licensed under the Apache License 2.0. See [LICENSE](LICENSE) for details.
