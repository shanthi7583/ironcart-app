# Logos and store graphics

The mark itself, for listings, letterheads and anywhere one is asked for.

| File | What it is |
| --- | --- |
| `pressgo-logo-square-1024.png` | Square mark, large |
| `pressgo-logo-square-512.png` | Square mark, small |
| `pressgo-logo-wordmark.png` | Mark with the name, transparent |
| `pressgo-logo-wordmark.jpg` | Same on white, for anything that rejects transparency |
| `play-feature-graphic-1024x500.png` | Play Store feature graphic — made by `brand-tools/make-feature-graphic.js` |

The Play graphic has **no alpha channel on purpose**: Play rejects a feature graphic
that carries one.

The app's own icons are not here — those live in [`../../icons/`](../../icons/) and are
named in `manifest.webmanifest`, which is what makes PressGo installable to a home
screen. Moving or renaming those breaks installation.
