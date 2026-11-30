# Marketing and print assets

Everything made for people to look at, in one place. Split by what you do with it, not
by what it looks like — you reach for these at different moments.

| Folder | What's in it | When you need it |
| --- | --- | --- |
| [`print/`](print/) | Shop card, A3 poster | Sending files to a print shop |
| [`social/`](social/) | Instagram posts, Story, Reel, profile pictures | Posting |
| [`logo/`](logo/) | Logos and the Play Store graphic | Listings, letterheads, anywhere a mark is asked for |

All of it is generated, not drawn by hand. The scripts live in
[`brand-tools/`](../../brand-tools/), one per output, and they overwrite the previous
version each run — so change the script, not the PNG. Each folder's README says which
script makes what.

## One file deliberately left behind

`public/brand/what-you-get.pdf` is **not** here, and should not be moved.

It is linked from the PressGo Instagram bio as `pressgo.co.in/brand/what-you-get.pdf`.
Moving it breaks that link for anyone who taps it, including people who saved it. Tidier
is not worth a dead link on the one page strangers actually visit.

If you ever want it moved, change the bio first, give it a few weeks, then move the file.
