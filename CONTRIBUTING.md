# Contributing to Vexzha

Thank you for contributing to Vexzha.

## Clean-Room & Licensing Policy

- Vexzha is licensed under **Apache-2.0**.
- Do **not** copy source code, stylesheets, assets, or binaries from GPL-licensed projects (such as `coflyn/Mori`) or proprietary icon packs. All PRs must be original clean-room contributions.
- Personal and educational media archiving only. Do not submit scrapers that circumvent paid DRM (Widevine/FairPlay/PlayReady).

## Local Development Workflow

```bash
pnpm install
npm run compile:scrapers
npm test
npm run audit:size
```

## Commit & Versioning Rules

- Follow **Conventional Commits 1.0.0** (`feat:`, `fix:`, `docs:`, `chore:`, `security:`).
- Ensure `npm run check:scrapers`, `npm test`, and `npm run audit:size` pass before opening a pull request.
