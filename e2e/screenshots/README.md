# The screenshots

Every page, in the light and the dark palette, at a desktop's and a phone's size, drawn in CI's browser image and
compared with the image committed under `baselines/`. A token change, an Ionic bump or a template edit can move every
screen and pass every other check; this is the one that looks.

```bash
bash e2e/screenshots/run.sh                                     # compare, as CI does
bash e2e/screenshots/run.sh -g 'cart/checkout'                  # one page
bash e2e/screenshots/run.sh --update-snapshots                  # draw the images that differ again
```

It needs Docker and `npm ci`, and neither the backend's stack nor an installed browser. CI's `e2e-screenshots` job runs
the first line, and the required `e2e` check fails with it.

| File | Owns |
|---|---|
| `playwright.config.ts` | the palettes, the sizes and how strict the comparison is |
| `pages.shots.ts` | how each page is reached, and what says it is drawn |
| `stub.ts` | the stand-in for the gateway and the realm |
| `fixtures.ts` | the data, and the instant every page is drawn at |
| `run.sh` | the pinned image, started here as a Playwright server |
| `baselines/<size>-<palette>/` | one image for each page |

## When a change is meant to move a page

Whoever makes the change regenerates, in the same pull request:

1. Run `bash e2e/screenshots/run.sh` and read which pages differ. A page the change was not meant to reach is a
   defect to fix, not an image to replace. Each page that differs leaves the image expected, the one drawn and their
   difference under `test-results/screenshots/`, which CI keeps as the failed job's `screenshots` artifact.
2. Run it again with `--update-snapshots` and commit the images with the change that moved them, never apart from it.
3. Say in the pull request's body which pages moved and why. *Files changed* shows the before and the after of each
   image side by side, and that is what its reviewer reads.

A page removed takes its images with it, by hand: a baseline no page is drawn for fails the run. A pull request that
moves the browser image (`tools/playwright-image/README.md`) owes the same three steps, since the new build may draw
text differently.

## What is held still

**The images are made in the image that checks them.** A font is drawn differently on each platform, so a baseline
from a developer's own browser would fail on CI's runner for good. The configuration refuses to load without the
container's address, so there is no way to write one by mistake.

**The data is fixed, and nothing is masked.** A mask hides what it covers, and a page's list is most of the page. So
`stub.ts` answers every request that leaves the application, a sign-in included, and a request it has no answer for
fails the test that sent it. The clock, the locale and the time zone are fixed too. The types in `fixtures.ts` are the
application's own, so a wire type that moves does not compile until the data does.

**The page list is the router's.** `PAGES` is keyed by the accessibility walk's route type, and
`src/app/app.routes.spec.ts` holds that list to the router, so a route added there compiles nowhere until its page is
drawn here.

**A page is drawn whole**: the viewport grows until the content needs no scrolling, since what is below the fold is in
no image. Each page is drawn in one state, the one that shows the most of it. Empty, loading and refused states are not
covered, and neither is WebKit: both would multiply the images, which are kept few because the repository keeps every
version of each.

## How strict it is

Any pixel that differs by any amount fails, `threshold: 0` and `maxDiffPixels: 0`. Playwright's own default passes a
small move of a colour, which is what a token change is. A relaxation is made in `playwright.config.ts` for the one
page that needs it, and recorded here with its reason and what was measured. There is none.

Playwright's comparison still ignores a pixel it takes for anti-aliasing, as it always does.
