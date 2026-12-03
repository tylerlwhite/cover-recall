# Cover Recall

Find the song you can picture but can't name.

Describe what you remember, like *"bright yellow cover with a cut-out photo of a man, saved sometime in 2024, the word whale comes to mind, short artist name"*, and Cover Recall ranks your Spotify library by how well each song fits all of it at once.

## How it works

- **Your library** comes from an [Exportify](https://exportify.app/) export ("Export All" gives liked songs, saved albums and every playlist with the dates you added them). A Spotify data download (`YourLibrary.json`) works too. There's no Spotify login: Spotify only allows a handful of users per developer app.
- **The cover** is matched with OpenAI's CLIP (ViT-B/32), running in your browser through [Transformers.js](https://huggingface.co/docs/transformers.js). Each cover is looked at once and the result is cached in IndexedDB.
- **Everything else you remember** is parsed into clues: when you saved it, when it came out ("sounds like the 80s"), words in the title, artist or album (typo-tolerant), what the artist's name looked like, colours, and playlists. Each clue nudges the score instead of filtering, so a half-wrong memory still works.
- **Optional:** look up full tracklists through Apple's iTunes Search API, so a word from a *different* song on the same album still finds it.

Nothing is uploaded. The page is static HTML, CSS and JS, so any static host works.

## Files

- `index.html`: layout and styles
- `core.js`: query parsing, fuzzy matching, scoring (no DOM, testable in Node)
- `app.js`: import, storage, UI
- `worker.js`: the CLIP model, in a Web Worker
