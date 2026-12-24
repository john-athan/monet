# The pictures in Monet

Each library has a painter. The device chooses the light. The four lights share the same picture so that the library stays recognisable when the palette changes.

| Library | Large painting (1536 × 1024) | Small painting (540 × 360) | Recurring detail |
| --- | --- | --- | --- |
| Monet | [The bridge](../client/art/monet.webp) | [Small](../client/art/monet-small.webp) | A lily, soft edges and flecks of reflected colour |
| Ernst | [The forest](../client/art/ernst.webp) | [Small](../client/art/ernst-small.webp) | An orange ring, rubbed grain and upright cuts |
| Magritte | [The apple](../client/art/magritte.webp) | [Small](../client/art/magritte-small.webp) | A floating apple, a cloud line and a fine inner frame |

The paintings are original images generated with the built-in OpenAI image generation tool. [The prompts](artwork-prompts.json) include a fourth image, a sheet of fictional holiday photographs used only to stage the [gallery screenshot](../../assets/screenshot.jpg) and the project previews. No household media went into those pictures.

## Where the images go

[Painting.svelte](../client/components/Painting.svelte) uses the small pictures in the library menu, the style chooser and empty states. Only the welcome screen asks for a full painting. The build hashes each WebP and the service worker preloads the three small files. The app serves the pictures locally. The travel photos stay out of the app.

[Wordmark.svelte](../client/components/Wordmark.svelte) draws the marks next to the library names in the active palette. The [launcher artwork](../tools/mark-monet.ts) uses separate vector paths for the bridge, the water and the lily so that the silhouette stays legible at small sizes.

## Keeping the clients together

Edit [shared/styles.ts](../shared/styles.ts) for the palettes, typefaces and drawing techniques. Keep the centre of each picture clear enough to recognise in a square portrait or a shallow strip. Place both sizes in [client/art](../client/art). Then run the generators from `app/`.

```sh
bun tools/styles.ts
bun tools/viewer.ts
bun run build.ts
bun test tests/styles.test.ts tests/viewer-build.test.ts
```

The styles generator uses `rsvg-convert` for the marks. It also copies each small WebP to `mac/Resources/painting-<theme>.webp` and `android/app/src/main/res/drawable-nodpi/painting_<theme>.webp`. If you change the launcher drawing, run `bun tools/mark-monet.ts` on macOS before these steps.

To update the illustrations in the repository, take a screenshot of a fictional library at 1408 × 934 and save it as `assets/screenshot.jpg`. From `app/`, run `bun tools/previews.ts` with libvips and `rsvg-convert` available. This rebuilds `assets/lights.svg`, `assets/social-preview.svg` and `assets/social-preview.png`.
