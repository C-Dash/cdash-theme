# PDF.js 6.5.438, legacy build

Mozilla's prebuilt viewer, `pdfjs-6.5.438-legacy-dist.zip` from
https://github.com/mozilla/pdf.js/releases/tag/v6.5.438 (sha256
`55138aa33b5f1f6f68809895338b947f395f344eb6381d424b2420d6daa6a844`).
Apache 2.0, see `LICENSE`.

Used by `view/common/resource-page-block-layout/media-embeds.phtml` to show
a Document's PDF on browsers with no PDF viewer of their own (Chrome on
Android). The legacy build, for older phones.

Trimmed from the release: source maps (`*.map`), the sample PDF,
`web/debugger.*`, and every locale but `en-US`. `web/locale/locale.json` is
cut to that one entry, so any other browser language falls back to English
instead of fetching a file that is not here. Nothing else is changed.

To upgrade: unpack the new legacy zip, apply the same trimming, and change
the folder name in `media-embeds.phtml`.
