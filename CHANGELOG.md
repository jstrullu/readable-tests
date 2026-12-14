# Changelog

All notable changes to this extension are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.2.1] — 2026-12-14

### Fixed

- Run with coverage ignored a `coverage.runsettings` file: only `coverage.settings.xml` next to the `.csproj` was picked up. The extension now looks for `coverage.settings.xml`, `coverage.runsettings` or a single `*.runsettings`, next to the project and then in parent folders up to the repository (`.git`) or solution (`.sln`) folder. Microsoft.Testing.Platform gets it with `--coverage-settings` (it accepts the `.runsettings` format), VSTest with `--settings`.

## [1.2.0] — 2026-12-14

### Added

- Run with coverage: a coverage button in the Tests view (all projects) and a context-menu entry on projects, classes and tests. The coverage is shown with VS Code's built-in coverage display: Explorer percentages, covered and uncovered lines and branches in the editor, Test Coverage view. Reports are read in Cobertura format from Microsoft.Testing.Platform (`--coverage`, with the project's `coverage.settings.xml` if present), VSTest (Microsoft Code Coverage collector), Vitest and Jest. A file tested by several projects adds up their coverage.

## [1.1.1] — 2026-12-14

### Fixed

- Debugging a Microsoft.Testing.Platform test (TUnit…) never stopped at breakpoints. The TRX report is an out-of-process extension: it made the launched process a controller that runs the tests in a child process, which the debugger was not attached to. Debug runs no longer ask for a TRX, so the tests run in the debugged process; their results come from the MTP server protocol, live, as in normal runs.

## [1.1.0] — 2026-12-13

### Added

- Visual Studio–like live results for Microsoft.Testing.Platform projects (TUnit, and the MSTest, NUnit and xUnit v3 MTP runners): tests are listed as soon as the test binary exists, before any run, then each test shows as running and turns green or red the moment it finishes. This uses MTP's server mode (JSON-RPC, the protocol of Visual Studio and C# Dev Kit), independent of the console language. The TRX file stays the source of the final results. If a test app does not connect in server mode, the run falls back to the command line. Debugging keeps the command line.

### Fixed

- .NET on a non-English system (French Windows, for example): the live passed / failed / skipped count never appeared, and build errors were not reported, because `dotnet` wrote localized words ("Réussi", "échec", "erreur") that the extension did not recognise. `dotnet` now runs with `DOTNET_CLI_UI_LANGUAGE=en`, unless you set that variable yourself. Test messages and stack traces from .NET are therefore in English.

## [1.0.0] — 2026-12-11

First stable release: the extension is no longer marked as preview on the Marketplace.

### Added

- Debug tests: a debug button on tests, classes / `describe` blocks and projects runs them under the VS Code debugger, then shows the results in the tree. JavaScript (Vitest, Jest, Angular CLI) uses the built-in Node debugger, with child processes attached (Jest runs in band). .NET uses the C# extension (`coreclr`): Microsoft.Testing.Platform and native xUnit v3 test apps are launched under the debugger; VSTest runs with `VSTEST_HOST_DEBUG=1` and the debugger attaches to the test host. Stop ends the debug session.
- Live progress: JavaScript results (Vitest ≥ 3, Jest, Angular CLI) appear file by file during the run, instead of when the project finishes. .NET test projects show a live passed / failed / skipped count in the tree, read from the console output (VSTest: `console;verbosity=normal` logger, unless one is already set in `readableTests.extraArgs`; Microsoft.Testing.Platform: `--output detailed`, retried without it if the platform rejects the option). Full .NET results still come from the TRX at the end.

## [0.5.0] — 2026-12-06

### Added

- Watch mode ([#13](https://github.com/jstrullu/readable-tests/issues/13)): an eye button in the Tests view turns it on. Saving a file reruns only the affected test projects — the JavaScript project containing the file, or the .NET test projects that are or reference the file's project (`ProjectReference`, transitively). Saves are debounced (1 s), and a save during a run queues a single rerun. Off by default.

### Fixed

- Summary view: long test names (theory parameters, nested suites) in "Slowest" and "Failures" overflowed the panel and hid the duration. Names now wrap (preferably after `_`, `.`, `,`, `(`), the class or suite is shown below in small type, durations are right-aligned in their own column, and the full name is in the tooltip.

## [0.4.3] — 2026-11-23

### Fixed

- After cancelling, a new run was refused with "A run is already in progress" until every killed process had fully closed, which could take a long time or never happen. Cancelling now hands control back within 1.5 s.
- A run no longer hangs when a test starts a background process (web host, container, server…) that inherits the console output: the run ends 2 s after the test process exits.
- Results folders left over by a cancelled run are cleaned up at startup.
- JavaScript: test files inside `wwwroot` or `bower_components` (copies of libraries with their own tests) were run by Vitest / Jest / the Angular CLI. They are now excluded, on top of the project's own exclusions.

### Added

- Setting `readableTests.js.exclude` (default `["**/wwwroot/**", "**/bower_components/**"]`): globs of JavaScript test files never run. Passed as `--exclude` to Vitest and the Angular CLI (merged with `angular.json`), and as a `--filter` module to Jest (the project's `testPathIgnorePatterns` is kept).

## [0.4.2] — 2026-11-23

### Fixed

- .NET: with central package management, a `<PackageVersion Include="TUnit">` in `Directory.Packages.props` made every test project of the repository detected as TUnit / MTP. Only actual package references are considered now, and the project's own references take precedence over inherited ones.
- xUnit v3: projects without `UseMicrosoftTestingPlatformRunner` were run with Microsoft.Testing.Platform options and failed with "unknown option: --results-directory". They now use the xUnit v3 native command line (`-result-trx`, `-class`, `-method`), launched directly like MTP binaries.

### Changed

- xUnit v3 projects that also reference `Microsoft.NET.Test.Sdk` no longer go through `dotnet test` / VSTest: the test binary is launched directly (faster). Set `readableTests.runner` to `vstest` to keep the previous behavior.
- New setting `readableTests.xunit3.extraArgs`.

## [0.4.1] — 2026-11-23

### Fixed

- .NET: large TRX reports failed with "Entity expansion limit exceeded: … > 1000" (XML parser security limit hit by ordinary `&lt;` / `&quot;` in messages, console output and stack traces).
- JavaScript: libraries copied into `wwwroot` (e.g. `wwwroot/lib/<package>`) or `dist` were detected as test projects. These folders are now excluded by default.
- "Run all" no longer fails on a JavaScript project whose dependencies are not installed: it is skipped and reported in the output, and marked "npm install required" in the tree.

### Changed

- README badges: Marketplace version and installs from vsmarketplacebadges.dev (shields.io retired them).
- Third-party notices are generated from the bundled dependencies at packaging time.

## [0.4.0] — 2026-11-22

First public release (preview).

### Added

- Dedicated test tree: Project › Class › Method › Case (.NET), Project › describe › test (JavaScript), with status, real elapsed time (parallel-aware) and one-line failure summaries.
- Failure details panel: assertion expression, expected/actual diff (character, line, whole value), mismatching member, `Assert.Multiple` support, inner exception chain, code excerpt, cleaned call stack, test output, raw message.
- Inline failure summary at the end of the assertion line, full message on hover.
- Microsoft.Testing.Platform support (TUnit, xUnit v3, MSTest/NUnit runners): direct launch of test binaries with TRX reporting, `--treenode-filter` / `--filter-class` / `--filter-method`.
- VSTest support (xUnit, NUnit, MSTest) through `dotnet test --no-build`.
- Fast runs: single build only when files changed, `--no-restore` when project files are unchanged, cached run commands, parallel projects, `launchSettings.json` environment variables, timing and build reason in the output.
- Run all, run project / class / method, rerun failures; filter by name, failures only.
- JavaScript support: Vitest (1–5), Jest (27+) and the Angular CLI (`@angular/build:unit-test`), through a reporter shipped with the extension (exact expected/actual values, stack traces, test locations, console output, files that fail to load).
- Run a single JavaScript test or `describe`, rerun failures, with only the selected tests updated.
- English and French UI.
