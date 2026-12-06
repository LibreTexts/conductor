# Visual regression testing

Playwright + Percy. Shared helpers live in `client/visual-tests/base.ts` and
`client/visual-tests/utils/`. Reusable flows live in `client/visual-tests/flows/`.

## What CI runs (default)

`npm run test:visual` runs **one** journey (`--project=journey`):

1. Login at `/fallback-auth` (screenshot)
2. Go to Commons `/`, then for the 1st, 3rd, and 5th books: screenshot catalog,
   open the book, screenshot again
3. Return Home, open My Projects, then project `W1YJsDeypu?reviewer=true`.
   Capture the list, detail, Edit Properties, Manage Team, Timeline, More Tools,
   Peer Review, its discussion, and one opened review, then return Home.

That is a single browser / single test with multiple Percy snapshots in one build —
not separate login/books/projects tests. Projects lives in its own
`flows/projects/` module and can also run independently after login.

Projects only opens views and closes dialogs; it never saves, publishes, pins,
or submits a review. Its API write guard aborts unexpected mutations and fails
the test. External project tools are not followed.

## Superadmin flow editor

Open **Control Panel → Visual Tests** (`/controlpanel/visual-tests`). Both the
screen and its API are restricted to LibreTexts superadmins. The Davis React UI
uses collapsible Books and Projects sections, one switch per screenshot, and a
flow-level switch to skip an entire flow. Sign-in is a prerequisite; its screenshot
is optional. Saved selections can be restored from the collapsed history section.
The Run button and branch selector appear only when the GitHub runner is connected.

The screen edits **coverage only**. Project ID, catalog positions, and widths stay
fixed to the committed defaults. Loading an older saved selection restores its
coverage, not its old fixture settings. Fixture settings can still be changed in
the repository configuration by a developer. The UI no longer exposes project IDs,
book positions, viewport controls, JSON import/export, or terminal commands.

Disabling a **screenshot** keeps the navigation needed by other screens. Disabling
a **flow** skips that flow and its children without forgetting their selections.
Unsupported new actions still need a code implementation.

`shared/visual-test-config.json` is the versioned default for local and CI runs.
The shared validator rejects unknown actions, malformed IDs, unsupported widths,
and incompatible configuration versions. To change automatic PR coverage, edit
and commit that file in the same PR. Saving a database revision
does **not** silently change CI coverage or Git history.

To run a custom configuration file locally, from `client`:

```sh
VISUAL_CONFIG_PATH=/absolute/path/visual-test-config.json npm run test:visual:mock:headed
```

The configuration is loaded once per worker. `VISUAL_CONFIG_JSON` is the CI
override and takes precedence over `VISUAL_CONFIG_PATH`, then the committed
default. Snapshot names stay stable independently of editor labels. Changing
the test data can itself cause a visual difference; compare like configurations.

### Connecting the Run button

Configure these **server-only** environment variables:

- `VISUAL_TEST_GITHUB_TOKEN`: a GitHub token with Actions write permission for
  the target repository. Never put it in a `VITE_` variable or commit it.
- `VISUAL_TEST_GITHUB_REPOSITORY`: defaults to `LibreTexts/conductor`.
- `VISUAL_TEST_GITHUB_REFS`: comma-separated allowed branches; defaults to `staging`.

The visual workflow must support `workflow_dispatch` in GitHub and be available
on the selected ref. The Run button saves the current configuration as a revision
and sends that exact revision to the fixed workflow. It never executes shell code
on the application server. GitHub's workflow-dispatch API returns the run URL;
the UI links to its progress and Percy build output. See
[GitHub workflow dispatch documentation](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event).

Manual runs use `visual-config/<branch>/<revision>` as their Percy branch and
the selected branch as their comparison target. They do not replace the normal
PR/push baseline. GitHub artifacts include the effective configuration and any
local captures/traces. Percy uploads still need the repository's `PERCY_TOKEN`.
Without runner credentials, editing and saving selections remain available, and
remote run controls are hidden. No GitHub workflow is dispatched by the editor's automated tests.

## Resilient selectors

Actions use explicit `data-testid` contracts plus narrowly scoped alternatives
(existing DOM IDs, exact routes, accessible labels, or a known review row).
`visual-tests/utils/controls.ts` deduplicates alternatives matching the same DOM
element. Exactly one visible match is required; zero or conflicting matches fail.
Fallback use is logged. Disabled controls still fail normal Playwright actionability
checks rather than switching to a different action. Broad color/position classes
are not used to guess which button to click.

A text change alone or a missing test ID can therefore be tolerated. Removing
all identifiers, changing routes/workflows, or introducing ambiguous controls
still requires updating the tests. Expectations after navigation remain in place.
See [Playwright locators](https://playwright.dev/docs/locators).

Focused checks, from `client`:

```sh
npx vitest run src/screens/conductor/controlpanel/VisualTests/config.test.ts
VISUAL_USE_REAL_BACKEND=0 VITE_DEV_BASE_URL=http://localhost:5000 npm run test:visual:isolated -- isolated/contracts
```

## Mocked API (no backend needed)

The visual tests check how pages **look**, not whether the backend works. CI has
no server or database, so `client/visual-tests/mocks/api.ts` answers every
`/api/v1/*` request with fixed data from `client/visual-tests/mocks/fixtures/`.
Local runs use the same mocks by default; the explicit `:real` commands below
use your running backend instead.

`VITE_DEV_BASE_URL=http://localhost:5000` gives the frontend an address for
constructing API URLs. Playwright intercepts those requests before they reach a
server; nothing needs to listen on port 5000. The GitHub workflow already sets
this value directly, so **do not add it as a GitHub secret**. Only `PERCY_TOKEN`
is needed as a secret for Percy uploads.

- Login is faked: the mocked `POST /auth/fallback-auth` sets the auth cookies the
  client checks for. Any email/password works; no credentials are needed.
- The catalog always returns the same books in the same order, with a flat
  placeholder instead of remote cover images, so Percy only diffs on UI changes.
- An endpoint without a mock returns 404 and logs
  `[visual mocks] unmocked API call: ...`. When you snapshot a new page, add a
  route for each call it logs.

## Isolated specs (opt-in only)

Login-only, books-only, and projects-only specs live under `visual-tests/isolated/` and run only when
you ask for them:

```sh
npm run test:visual:isolated
npm run test:visual:isolated:headed

# Projects only, with fixed mock data and local screenshots
VISUAL_USE_REAL_BACKEND=0 VITE_DEV_BASE_URL=http://localhost:5000 npm run test:visual:isolated -- isolated/projects
```

## One-time Percy setup

1. Open the existing Percy Web project (or create one).
2. Copy its write-only project token from the Percy project settings.
3. In GitHub, open **Settings → Secrets and variables → Actions** and create
   repository secrets:
   - `PERCY_TOKEN` — Percy write token
4. Install the Percy GitHub app for this repository and link it to the Percy
   project.
5. Run the Visual Regression workflow on `staging` once to establish its baseline.
   Pushes to both `staging` and `master` refresh their respective baselines after
   a pull request has been reviewed and merged.

The token must never be committed. Pull requests from forks do not
receive secrets; their workflow still verifies that the browser scenario loads,
but it does not upload snapshots to Percy.

## Run locally

Best way to preview what the journey captures (visible browser):

```sh
cd client
npx playwright install chromium
npm run test:visual:mock:headed
```

Screenshots are written to **`client/test-results/visual/`** (gitignored). Open that
folder after the run to review PNGs at 375 and 1280 widths. No Percy upload.

The `:mock` commands explicitly set the same API address as CI and run the same
mocked journey. Playwright starts the frontend at `http://localhost:3000` (or
reuses an existing frontend there). No backend, database, or login credentials
are needed. The older `:local` and `:headed` commands also use mocks; they do not
test your real local backend or database. Local PNG rendering can differ from
Percy's rendering, but the journey and API fixtures are shared.

Other local commands:

```sh
# Same journey, headless (still writes local PNGs)
npm run test:visual:mock

# Optional isolated pieces only
npm run test:visual:isolated:headed

# Percy upload (same journey CI uses; no local PNGs)
PERCY_TOKEN=... npm run test:visual
```

Flows call one helper (`captureVisualSnapshot`): Percy on `npm run test:visual` /
CI, local PNGs on `:local` / `:headed`. Never both.

No backend or login credentials are needed (see **Mocked API** above).
`PERCY_TOKEN` is a GitHub Actions secret (or set in the shell for local Percy runs) —
it is not stored in `client/.env`.

## Run locally against your real backend and database

Start your local backend and its database as usual. In `client/.env`, set:

```dotenv
VITE_DEV_BASE_URL=http://localhost:5000
VISUAL_AUTH_EMAIL=your-local-test-account@example.com
VISUAL_AUTH_PASSWORD=your-local-test-account-password
```

Use the backend's actual URL if it runs on a different port. These must be valid
fallback-auth credentials for an account in the database your backend uses.
Keep credentials in your uncommitted `.env`; do not prefix them with `VITE_`.

From `client`, run either:

```sh
# Real API and login, headless browser
npm run test:visual:real

# Real API and login, visible browser
npm run test:visual:real:headed
```

These commands set `VISUAL_USE_REAL_BACKEND=1`, skip API mocks and fake cookies,
and read `VISUAL_AUTH_EMAIL` / `VISUAL_AUTH_PASSWORD` from your environment or
`client/.env`. They start or reuse the frontend on port 3000, but do not start
the backend or database. A reused frontend must already use the correct API URL;
restart it if you changed its configuration.

The journey logs in and opens the 1st, 3rd, and 5th Commons books, so your database
must provide at least five visible catalog books and project `W1YJsDeypu`, with
permission to view its controls. CI supplies a synthetic project with that ID
from `mocks/fixtures/project.ts`; it does not read or update your real project.
Screenshots are saved to
`client/test-results/visual/` with no Percy upload. Live data can change between
runs. The external support widget remains blocked in both modes.

Use `:mock` / `:mock:headed` to return to the fixed data used by CI. Avoid setting
`VISUAL_USE_REAL_BACKEND` in `.env`; the commands select the mode for you.
