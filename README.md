<p align="center">
  <img src="https://raw.githubusercontent.com/conao3/ts-apollo-server-integration-hono/master/docs/assets/banner.png" alt="apollo-server-integration-hono: Apollo Server integration for Hono" width="880">
</p>

<p align="center"><strong>Serve Apollo Server 5 and 6 from a Hono app, with streamed incremental delivery</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@conao3/apollo-server-integration-hono"><img src="https://img.shields.io/npm/v/@conao3/apollo-server-integration-hono" alt="npm version"></a>
  <a href="https://github.com/conao3/ts-apollo-server-integration-hono/actions/workflows/ci.yml"><img src="https://github.com/conao3/ts-apollo-server-integration-hono/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a>
  <a href="https://github.com/conao3/ts-apollo-server-integration-hono/blob/master/LICENSE"><img src="https://img.shields.io/github/license/conao3/ts-apollo-server-integration-hono" alt="License: Apache-2.0"></a>
  <a href="https://github.com/conao3/ts-apollo-server-integration-hono/stargazers"><img src="https://img.shields.io/github/stars/conao3/ts-apollo-server-integration-hono?style=flat" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#install">Install</a> |
  <a href="#usage">Usage</a> |
  <a href="#context">Context</a> |
  <a href="#incremental-delivery">Incremental delivery</a> |
  <a href="#development">Development</a> |
  <a href="#release">Release</a> |
  <a href="https://www.npmjs.com/package/@conao3/apollo-server-integration-hono">npm</a>
</p>

# apollo-server-integration-hono

[Apollo Server](https://www.apollographql.com/docs/apollo-server) integration for [Hono](https://hono.dev).

It passes the whole `@apollo/server-integration-testsuite`, including incremental delivery (`@defer` / `@stream`), and streams `multipart/mixed` responses as Apollo Server produces them.

- `startServerAndCreateHonoHandler` starts Apollo Server in the background; `createHonoHandler` mounts a server you have already started.
- Your `context` function receives the Hono context `c`, typed with the `Env` of your app.
- Headers from Hono middleware, such as `hono/cors`, stay on the GraphQL response.
- The package uses Web standard APIs and depends on `@apollo/server` and `hono` alone.

## Install

```sh
pnpm add @conao3/apollo-server-integration-hono @apollo/server graphql hono
```

The package needs `@apollo/server` 5 or 6, `hono` 4 or 5 and Node.js 20 or later. Apollo Server 6 needs graphql 17 and Node.js 22.18 or later. Apollo Server 5 needs graphql 16, so install `graphql@16` with it. With Hono 4, use 4.4 or later: older releases can drop cookies set by middleware. On Node.js, also install `@hono/node-server` to run the example below.

pnpm 12 ends `pnpm add` with an error until you decide which dependencies may run build scripts. Apollo Server works without the build script of `@apollo/protobufjs`, so turn it off in `pnpm-workspace.yaml`:

```yaml
allowBuilds:
  "@apollo/protobufjs": false
```

## Usage

```ts
import { ApolloServer } from "@apollo/server"
import { startServerAndCreateHonoHandler } from "@conao3/apollo-server-integration-hono"
import { serve } from "@hono/node-server"
import { Hono } from "hono"

const server = new ApolloServer({
  typeDefs: `#graphql
    type Query {
      hello: String!
    }
  `,
  resolvers: { Query: { hello: () => "world" } },
})

const app = new Hono()
app.on(["GET", "POST"], "/api/graphql", startServerAndCreateHonoHandler(server))

serve({ fetch: app.fetch, port: 4000 })
```

`startServerAndCreateHonoHandler` starts the server in the background, so call it once at startup and do not call `server.start()` yourself. It returns a Hono handler, which works on every runtime Hono supports.

If you want startup to fail before the HTTP server starts listening, start Apollo explicitly and use `createHonoHandler` instead:

```ts
import { createHonoHandler } from "@conao3/apollo-server-integration-hono"

await server.start()
app.on(["GET", "POST"], "/api/graphql", createHonoHandler(server))
```

Use this **instead of** the background startup example above. You can mount more than one handler for the same started server. Your application still owns shutdown and can call `await server.stop()`.

On POST, the handler parses `application/json` and media types ending in `+json`, including those with parameters such as `charset=utf-8`. Malformed JSON gets a plain-text `400`; empty bodies and unsupported media types go to Apollo for validation. Hono middleware can share the body with the handler by reading it through `c.req.json()` or `c.req.text()` rather than through `c.req.raw`. Apollo parses GET query parameters, including automatic persisted-query extensions.

### Context

The `context` function receives the Hono context as `c`. Give its argument the `Env` of your app to read variables set by middleware:

```ts
import type { HonoContextFunctionArgument } from "@conao3/apollo-server-integration-hono"

type AppEnv = { Variables: { user: string } }
type GraphQLContext = { user: string }

const app = new Hono<AppEnv>()
app.use(async (c, next) => {
  c.set("user", c.req.header("x-user") ?? "anonymous")
  await next()
})
app.post(
  "/api/graphql",
  startServerAndCreateHonoHandler(new ApolloServer<GraphQLContext>({ typeDefs, resolvers }), {
    context: async ({ c }: HonoContextFunctionArgument<AppEnv>) => ({ user: c.get("user") }),
  }),
)
```

Headers set by Hono middleware are kept alongside Apollo's response headers. `Set-Cookie` and `Vary` from Apollo are appended to the values already set by Hono middleware. Errors raised while creating context are handled by Apollo.

### Incremental delivery

Apollo Server 6 sends `@defer` and `@stream` results in parts with graphql 17. Apollo Server 5.1 and later do so only with graphql `17.0.0-alpha.9`, as the [Apollo Server docs](https://www.apollographql.com/docs/apollo-server/workflow/requests#incremental-delivery-experimental) say. Declare the directive in your schema:

```graphql
directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT
```

A client that sends `accept: multipart/mixed; incrementalSpec=v0.2, application/json` then gets a `multipart/mixed` response, and the handler streams each part as the response body is read. Canceling the body closes Apollo's iterator.

## Development

```sh
nix develop          # Node.js 26, pnpm and a local Vite+ CLI wrapper
vp install           # installs dependencies and the pre-commit hook
vp run check         # format, lint, type check, unit tests and the Apollo Server integration test suite
vp pack              # builds dist/ and the example bundle
nix build .#build    # builds the package with Nix
nix flake check      # checks the format of the Nix files
nix fmt              # formats the Nix files
nix run              # starts the example server at http://localhost:4000/api/graphql (PORT overrides the port)
```

Unit tests in `test/unit/` run on Vitest. The Apollo Server integration test suite in `test/integration/` runs on Jest in full, including incremental delivery. Apollo Server 6 is ESM only, so run Jest with `NODE_OPTIONS=--experimental-vm-modules`, as `vp run check` does.

When `pnpm-lock.yaml` changes, update `hash` in `flake.nix` (set it to `pkgs.lib.fakeHash`, run `nix build .#build`, and use the `got:` value).

## Release

A maintainer releases from `master` with one manual run of `release.yml`. Choose `patch`, `minor` or `major`:

```sh
gh workflow run release.yml --ref master -f version_bump=patch
```

The run bumps `version` in `package.json`, runs `vp run check`, packs the package, pushes the version commit to `master` with the annotated tag `v<version>`, publishes the package to npm with provenance through npm trusted publishing, and creates the GitHub Release. If a job after the tag push fails, re-run the failed jobs of the same run. `version` in `package.json` on `master` stays at the latest version published to npm.

## License

Apache-2.0
