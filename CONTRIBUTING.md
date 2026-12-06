# Contributing

By taking part in this project you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

```bash
npm install
npm test          # unit tests (TRX/message parsing, diff, filters, detection, build tracker, translations)
npm run package   # builds the .vsix
```

Press **F5** in VS Code to start an Extension Development Host.

- User-facing strings go through `t('English message {0}', arg)` (`src/i18n.ts`) and need a French entry in `l10n/bundle.l10n.fr.json`; manifest strings live in `package.nls.json` / `package.nls.fr.json`. `npm test` fails on any missing or orphan translation.
- JavaScript reporters live in `reporters/` (plain JS, loaded by Vitest / Jest from the extension folder). Real outputs used by the tests are in `test/fixtures/js/`.
- `ThirdPartyNotices.txt` is generated from the installed production dependencies (`scripts/third-party-notices.mjs`) every time the extension is packaged; commit the refreshed file when dependencies change.
- Releases: bump `version` in `package.json`, add a `CHANGELOG.md` entry, then push a `vX.Y.Z` tag. The `Release` workflow publishes to the VS Code Marketplace and Open VSX.
