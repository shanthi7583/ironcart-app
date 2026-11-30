# Social assets

For Instagram and anywhere else the shop is shown rather than printed. These sell the
app-building service to other shops — they are not for Nagaraj's customers, who get the
card and the poster in [`../print/`](../print/).

| File | Size | What it is |
| --- | --- | --- |
| `social-app-service-1080.png` | 1080×1080 | Feed post — the service and its prices |
| `social-repair-shops-1080.png` | 1080×1080 | Feed post aimed at repair shops |
| `story-app-service-1080x1920.png` | 1080×1920 | Story, with room for a link sticker |
| `reel-app-service.mp4` | 1080×1920, 14s | Reel. Silent — add trending audio in the app |
| `insta-avatar-*.png` | 1080×1080 | Profile picture, four variants |
| `insta-avatar-comparison.png` | — | The four shown at 320, 110, 56 and 32px, to choose from |

## The avatar

Instagram crops to a circle and shows it at about 32px beside every comment. The
comparison sheet exists because that argument is settled by looking at it small, not by
opinion. `insta-avatar-text` was the one chosen — the name stays legible where the
glyph alone says nothing.

## Regenerating

```bash
cd brand-tools
npm install     # first time only
node make-social-card.js      # feed post
node make-story-card.js       # story
node make-repair-card.js      # repair-shop post
node make-reel.js             # reel — needs ffmpeg on PATH
node make-insta-avatar.js     # avatars and the comparison sheet
```

Prices and the contact line are plain strings near the top of each script. **Keep the
feed post and the Story in step** — they carry the same prices and look careless when
they disagree.
