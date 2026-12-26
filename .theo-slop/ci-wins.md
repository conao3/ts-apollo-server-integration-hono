# CI execution-time audit

Wins: 2. Step times come from GitHub Actions; savings are estimates, because no workflow was changed or run.

## Where the time goes

CI run 51735328841 (push, 2026-12-25), 80 s of steps:

| Step | Seconds |
| --- | --- |
| install-nix-action | 6 |
| `vp install` (includes fetching the devShell) | 15 |
| `vp run check` | 6 |
| `vp pack` and load checks | 1 |
| `nix flake check` | 3 |
| `nix build .#build` | 48 |

`nix build .#build` took 30 to 54 s in the six CI runs sampled. From the log of this run: about 11 s from the start of the Node.js source derivation to the next build, 4 s for the npm hook and the pnpm state tool, 19 s for the pnpm dependency derivation, 11 s for the package itself, and about 3 s of evaluation.

## CI-1: run `nix build .#build` in its own job (about 17 s of wall time per run)

The build shares no output with the earlier steps, so it can run in parallel. The build job would take about 63 s (7 s setup, about 8 s to refetch store paths the devShell had supplied, 48 s build) against 80 s now. The check job would take about 32 s. Cost: about 15 s more runner time.

Alternative, not additive: cache the Nix store between runs. The Node.js source, hook and pnpm dependency derivations (about 34 s in this run) change only with the lock files. The net gain depends on restore time, which was not measured, and it adds an action to `actions.lock`.

## CI-2: drop `npm install -g npm@latest` from the publish job (4 s per release)

The step took 4 s in release run 49979752099. Trusted publishing needs npm 11.5.1 or later, and Node.js 26.15.0 in the devShell bundles npm 11.21.3. Confirm the npm version that setup-node installs first. This is in `release.yml`, so it needs the owner's approval.

## Checked, no win

- `concurrency` with cancellation and `timeout-minutes` are set in `ci.yml`; every job in `release.yml` has a timeout.
- No `--max-jobs 1`.
- The repeated `nix develop` calls cost about 1 s in total or less.
- The 11 minute run 48632402864 spent about 60 s in steps; the rest was outside them.
