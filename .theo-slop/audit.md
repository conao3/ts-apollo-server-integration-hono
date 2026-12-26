# Slop audit

Base: `1b0c82a010dcbeb57013184ba983ba7a632150cc`. Audit only; no source or test file was changed.

## Findings: 4

### SLOP-1 (medium): Canceling an incremental response before its second read leaves the operation's source iterator open

- Location: src/index.ts, toBody() cancel()
- Evidence: Real Apollo Server 6.0.1 with @stream over an async generator resolver. Cancel after 0 or 1 body reads: the resolver's finally block had not run 330 ms later. Cancel after 2 or 3 reads: it had run by 80 ms.
- Cause: Apollo's writeMultipartBody is an async generator that enters `for await (subsequentResults)` only on its second next(). return() before then finishes the outer generator without touching subsequentResults. The root cause is upstream; the adapter cannot reach subsequentResults.
- Suggested fix: In cancel(), advance the iterator until two next() calls have been issued (ignoring their rejections), then call return(). A scratch copy with this change ran the finally block by 80 ms for 0, 1, 2 and 3 reads. It pulls up to two extra results after cancel, and the existing unit test that expects one next() call would need changing. An upstream fix in Apollo is the cleaner option. The full suites were not run against the scratch change.

### SLOP-2 (low): return() on a chunked body for a bodyless status is untested and does not close Apollo's results

- Location: src/index.ts, toResponse() 204/205/304 branch
- Evidence: Deleting the return?.() line leaves all 30 unit and 273 integration tests passing. The generator has not started at that point, which is the 0-read case of SLOP-1; this branch itself was not run with a real incremental response.
- Suggested fix: Share one close helper with SLOP-1 and add a test with a chunked 204 response.

### SLOP-3 (low): The non-SyntaxError rethrow is unreachable in practice

- Location: src/index.ts, JSON.parse catch block
- Evidence: JSON.parse on a string without a reviver throws SyntaxError. A 4 MB body nested 2,000,000 deep parsed without error. Removing the branch leaves all tests passing.
- Suggested fix: Catch without the instanceof check.

### SLOP-4 (low): toUpperCase() is redundant for GET and POST

- Location: src/index.ts, raw.method.toUpperCase()
- Evidence: Fetch Request already normalizes get and post, the only methods Apollo accepts. Removing the call leaves all tests passing.
- Suggested fix: Use raw.method. Optional: a custom Request object that skips normalization would behave differently.

## Tests

- 10 of 10 runs passed for each suite: 30 unit tests and 273 integration tests, no flakes. Timings are in `baseline.json`.
- 21 mutants of `src/index.ts` were run against both suites; 16 were caught.
- Survivors: `no-toUpperCase`, `no-rethrow-branch`, `search-no-slice`, `no-trim`, `no-chunked-return-204`.
  - `no-toUpperCase`, `no-rethrow-branch` and `no-chunked-return-204` are SLOP-4, SLOP-3 and SLOP-2.
  - `search-no-slice` is equivalent for Apollo, because URLSearchParams drops a leading `?`. Keep the slice.
  - `no-trim` is a small test gap: no test sends whitespace before the `;` in a content type.
- No test is proposed for deletion. "answers a query" and "answers a GET query" overlap later transport tests, but they are cheap and the whole unit suite takes about 1.1 s.
- The repository's own tests contain no sleeps.

## Checked, no finding

- Apollo statuses outside 200 to 599 become a Hono 500, because Fetch Response rejects them.
- HEAD and OPTIONS reach Apollo and get 405.
- A request body stream that errors gives a 500.
- The `+json` media type regex took 0.33 ms on a 65 KB hostile header.
