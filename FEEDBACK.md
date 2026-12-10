# Friction log (DevX feedback)

Started Tue Dec 8, before kickoff, while setting up a throwaway practice sandbox, and continued in this repo from kickoff (Thu Dec 10).

To be transparent with the organizers, who are measuring onboarding: I installed the toolchain and practised with the generated example before the hacking phase began. No project code was written before kickoff.

**Environment:** Windows 11, WSL2 Ubuntu 26.04, 7 GB RAM in WSL, cardano-init 0.6.0, Aiken 1.1.24, Node 22.23.5, just 1.59.0, Yaci DevKit 0.12.0 (npm).

| # | When | Tool / doc | What I tried | What happened | Time lost | Suggestion |
|---|---|---|---|---|---|---|
| 1 | 12-08 | cardano-init `--contracts-library` template | Generated the sandbox and read the pins | `on-chain/aiken.toml` pins `contracts-library-aiken` **v0.1.0**, but `off-chain/package.json` pins `@contracts-library/meshjs` **0.2.0**. The template's own comment says to "bump together", and the library README says both ship the same version. | about 5 min | Pin both to the same release; add a CI check that they match. |
| 2 | 12-08 | cardano-init (`.env`) | Generated a project for a hackathon that requires preprod | The generated `.env` has `CARDANO_NETWORK=preview`, and the summary box shows "network preview". | about 2 min | Add a `--network` flag, or ask during interactive setup. |
| 3 | 12-08 | Yaci DevKit + `devnet/scripts/devnet-test.sh` | Ran a cold `just test` right after install | The first `yaci-devkit up` downloads cardano-node (207 MB) and the Yaci Store components. On a slow connection that takes far longer than the readiness probe's fixed **150 s**, so the test failed with "Cluster not found: default", and teardown killed the partial download. Each retry starts again. | about 15 min, plus a 63 min one-time download (2.6 GB) | Pre-download components in `doctor` or a `just -f devnet/Justfile setup` recipe; make the timeout configurable; recognize "still downloading" and say so. |
| 4 | 12-08 | `devnet/Justfile` | Read how `test` works | `just test` **skips and still passes** when yaci-devkit is missing, so a green run can hide the absence of the end-to-end test that the hackathon requires. | none | Print a loud "devnet e2e SKIPPED" line, or fail when `CI` isn't set. |
| 5 | 12-08 | Installing `just` | Followed the doctor's suggestion (`apt` needs sudo) and then just.systems' install script | just.systems didn't resolve from this network. I used the GitHub release binary instead. Environment issue, not a cardano-init one. | about 5 min | The doctor could offer a no-sudo GitHub-release option for `just` on Linux. |
| 6 | 12-08 | Node in WSL | First `npm` on PATH | WSL resolved the **Windows** npm (`/mnt/c/Program Files/nodejs`) until nvm's Node was loaded. Easy to end up mixing toolchains. | about 2 min | The doctor could warn when `node` or `npm` resolve to `/mnt/c/...` inside WSL. |
| 7 | 12-10 | cardano-init `--contracts-library` template | Fixed finding #1 in the real repo: bumped `contracts-library-aiken` to v0.2.0 to match `@contracts-library/meshjs` 0.2.0 | Compiles cleanly, and the template's 7 on-chain checks still pass. Nothing to change in the gift-card code. | about 3 min | Ship the matching pin. |
| 8 | 12-10 | npm (`off-chain` first install) | First `just build` in the new repo | `npm install` for the off-chain component (227 packages) took **9 minutes** on this connection, before any build output. The Justfile hides npm output (`--loglevel=error`), so it looks hung. | about 9 min | Print a one-line "installing dependencies (first run only)" message before the silent install. |
| 9 | 12-10 | `contracts-library-aiken` v0.2.0 | Read the library to find what to compose | The useful pieces are easy to find and well documented: `vesting/linear.vested_quantity`, `settings/utils.get_settings_datum`, `withdraw_zero.accept_registration`, `authorization.is_authorized`. One gap for consumers: nothing on-chain checks that a vesting UTxO actually holds the totals in its datum, so a contract that reads a stream as collateral must cap by the real locked quantity itself. The doc comment says so; it is easy to miss. | none | A `locked_remaining(datum, output, now)` helper would make the safe reading the default. |

## Notes on AI-assisted development

(Fill in during the build: where Claude or the cardano-dev-skills gave correct or outdated Cardano and Mesh API advice, and how long each detour took.)
