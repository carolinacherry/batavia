# Contributing to Batavia

Bug reports and fixes are welcome. In a bug report, give the steps that led to the problem, what you saw, and what you expected to see.

## Pull requests

1. Describe a large change in [an issue](../../issues) before you write it, so you don't build something that can't be merged.
2. Try your change in the demo with `npx -y pnpm@10.20.0 demo`. It runs a made-up mailbox on your own machine and can't send mail. [Running, connecting and checking](docs/running.md) covers the other ways to run Batavia.
3. Read [AGENTS.md](AGENTS.md). It lists the rules the code has to keep, and it applies to people as well as coding agents.
4. Run `npx -y pnpm@10.20.0 build`, then the same command with `check:ui`, `check:agents` and `check:security`. They start their own throwaway instance and need Chrome. Never run a check against your live data.
5. Anything taken from another project, such as code, a font or an icon set, needs its license file in [licenses/](licenses).
6. Send one change per pull request. In the description, list the checks you ran and what you tried by hand.

Batavia is under the [Apache License 2.0](LICENSE), and contributions are accepted under the same license.

If you've found a security problem, don't open an issue. [SECURITY.md](SECURITY.md#reporting-a-problem) explains how to report it privately.
