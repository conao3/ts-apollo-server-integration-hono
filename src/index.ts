import { HeaderMap } from "@apollo/server"
import type {
  ApolloServer,
  BaseContext,
  ContextFunction,
  HTTPGraphQLRequest,
  HTTPGraphQLResponse,
} from "@apollo/server"
import type { Context, Env, Handler } from "hono"
import type { StatusCode } from "hono/utils/http-status"

export type HonoContextFunctionArgument<E extends Env = Env> = {
  c: Context<E>
}

export type HonoHandlerOptions<TContext extends BaseContext, E extends Env = Env> = {
  context?: ContextFunction<[HonoContextFunctionArgument<E>], TContext>
}

export function startServerAndCreateHonoHandler<E extends Env = Env>(
  server: ApolloServer,
  options?: HonoHandlerOptions<BaseContext, E>,
): Handler<E>
export function startServerAndCreateHonoHandler<TContext extends BaseContext, E extends Env = Env>(
  server: ApolloServer<TContext>,
  options: Required<HonoHandlerOptions<TContext, E>>,
): Handler<E>
export function startServerAndCreateHonoHandler<TContext extends BaseContext, E extends Env = Env>(
  server: ApolloServer<TContext>,
  options?: HonoHandlerOptions<TContext, E>,
): Handler<E> {
  server.startInBackgroundHandlingStartupErrorsByLoggingAndFailingAllRequests()
  return makeHonoHandler(server, options)
}

export function createHonoHandler<E extends Env = Env>(
  server: ApolloServer,
  options?: HonoHandlerOptions<BaseContext, E>,
): Handler<E>
export function createHonoHandler<TContext extends BaseContext, E extends Env = Env>(
  server: ApolloServer<TContext>,
  options: Required<HonoHandlerOptions<TContext, E>>,
): Handler<E>
export function createHonoHandler<TContext extends BaseContext, E extends Env = Env>(
  server: ApolloServer<TContext>,
  options?: HonoHandlerOptions<TContext, E>,
): Handler<E> {
  server.assertStarted("createHonoHandler()")
  return makeHonoHandler(server, options)
}

function makeHonoHandler<TContext extends BaseContext, E extends Env>(
  server: ApolloServer<TContext>,
  options: HonoHandlerOptions<TContext, E> | undefined,
): Handler<E> {
  const contextFunction = options?.context
  return async (c) => {
    const { raw } = c.req
    const method = raw.method.toUpperCase()
    const headers = new HeaderMap(raw.headers)
    let body: unknown

    if (method === "POST" && isJSONMediaType(headers.get("content-type"))) {
      // Read through Hono so middleware can use the same cached request body.
      const text = await c.req.text()
      try {
        body = text === "" ? {} : JSON.parse(text)
      } catch (error) {
        if (!(error instanceof SyntaxError)) {
          throw error
        }
        return c.text("Invalid JSON request body", 400)
      }
    }

    const httpGraphQLRequest: HTTPGraphQLRequest = {
      method,
      headers,
      search: new URL(raw.url).search.slice(1),
      body,
    }

    const response = await server.executeHTTPGraphQLRequest({
      httpGraphQLRequest,
      context: async () => {
        if (contextFunction) {
          return contextFunction({ c })
        }
        // The overload accepting no callback is for BaseContext only.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        return {} as TContext
      },
    })

    return toResponse(c, response)
  }
}

function isJSONMediaType(contentType: string | undefined): boolean {
  const mediaType = contentType?.split(";")[0]?.trim().toLowerCase() ?? ""
  return mediaType === "application/json" || /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+\+json$/.test(mediaType)
}

async function toResponse<E extends Env>(
  c: Context<E>,
  response: HTTPGraphQLResponse,
): Promise<Response> {
  const { status = 200, body } = response
  const headers = new Headers([...response.headers])
  // These headers accumulate, so append them to the values set by Hono middleware.
  for (const name of ["set-cookie", "vary"]) {
    const value = headers.get(name)
    if (value !== null) {
      c.header(name, value, { append: true })
      headers.delete(name)
    }
  }
  // Apollo accepts numeric HTTP statuses; Fetch validates them at runtime.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const init = { status: status as StatusCode, headers }
  // Fetch Response disallows even an empty string body for these statuses.
  if (status === 204 || status === 205 || status === 304) {
    if (body.kind === "chunked") {
      // Do not delay the empty response until Apollo's pending result settles.
      closeChunks(body.asyncIterator[Symbol.asyncIterator](), 0).catch(() => {})
    }
    return c.newResponse(null, init)
  }
  return c.newResponse(toBody(body), init)
}

function toBody(body: HTTPGraphQLResponse["body"]): string | ReadableStream<Uint8Array> {
  if (body.kind === "complete") {
    return body.string
  }

  const encoder = new TextEncoder()
  const iterator = body.asyncIterator[Symbol.asyncIterator]()
  let reads = 0
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        reads += 1
        const { done, value } = await iterator.next()
        if (done) {
          controller.close()
        } else {
          controller.enqueue(encoder.encode(value))
        }
      },
      async cancel() {
        await closeChunks(iterator, reads)
      },
    },
    { highWaterMark: 0 },
  )
}

// Apollo's generator yields the initial result before it starts iterating over the subsequent
// results, so return() closes their source only after next() has been called twice.
async function closeChunks(iterator: AsyncIterator<string>, reads: number): Promise<void> {
  for (let count = reads; count < 2; count += 1) {
    // Each read must settle before the next one: the first may already end the iterator.
    const { done } = await iterator.next()
    if (done) {
      return
    }
  }
  await iterator.return?.()
}
