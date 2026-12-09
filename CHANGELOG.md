# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.1] - 2026-12-09

### Fixed
- **Data Safety (`SCHEMA_COLLISION` guard)**: Added a table-schema fingerprint check (`assert_schema_lineage`) for `schema_version="3"` databases across `read_connection`, `validate_database`, `ensure_schema`, and `rollback` snapshot restoration. Any database claiming `schema_version="3"` whose tables (excluding `sqlite_*` internal tables) or `decks` column structure do not match upstream v3 — including local fork v3 databases and hybrid databases — now fails closed on both reads and writes with `SCHEMA_COLLISION` before touching disk bytes, switching `journal_mode`, or creating backups.
- **MCP & Panel Error Exposure**: Preserved structured `error_code` (`vault_error_code` / `vault.error_code`) in `VaultClient`, `mtg_vault_status`, `mtg_lookup_card`, `mtg_vault_search`, and `/api/stock` so colliding or unsupported vaults are surfaced explicitly instead of appearing healthy or merely unowned.

## [1.1.0] - 2026-12-09

### Added
- Standalone open-source repository structured as a WorkBuddy Agent Plugins 1.0.0 marketplace (`magetechstudio-mtg-plugins`) containing the `mtg-card-viewer` plugin.
- Deterministic marketplace archive packaging (`dist/mtg-card-viewer-marketplace-v1.1.0.zip`) with Unix permission preservation, SHA-256 checksums, GitHub Releases distribution, and GitHub Pages hosting.
- Local and CI dual-layer sanitization & schema validation gate (`scripts/validate.mjs`), including self-scan verification and version consistency checks across manifests, runtime code, and docs.
- Enhanced Python discovery (`detectPython`) supporting `MTG_PYTHON` and WorkBuddy bundled Python installations (`versions/current`), plus `MTG_VAULT_PROTECTED_PATHS` user-configurable path protection.
- Explicit `MTG_TRANSLATE_DISABLED` opt-out switch and strict `https://` / loopback hostname enforcement for translation API endpoints.

### Changed
- **Breaking (Schema v3)**: Renamed the `decks` table column for deck note files to `note_filename`, bumped `SCHEMA_VERSION` to `"3"` and `ENGINE_VERSION` to `3`, and added safe automatic migration for v1/v2 vaults (including cross-version rollback mapping and read-only in-memory upgrades). If you commit `.mtg-vault/vault.sqlite3` to Git across multiple machines, upgrade all machines to `1.1.0+` together.
- Renamed the vault management skill to `mtg-project-vault` to avoid name collisions with external vault skills.
- Simplified `scripts/install_local.mjs` to register only the `magetechstudio-mtg-plugins` marketplace without writing duplicate global MCP or skill entries.
- Switched vault update timestamps from a hardcoded timezone offset to the host system's local timezone.
- Preserved Markdown link labels when pasting single-tab panel links without a `card=` query parameter in `card_matcher.mjs`.

### Removed
- Removed legacy external vault migration commands and historical bootstrap importers; disaster recovery across machines is handled via Git-tracked `.mtg-vault/vault.sqlite3`, while local undo uses `.mtg-vault/backups/` and `rollback`.
- Removed card-face Oracle text AI translation; card faces display official Chinese prints when available and English Oracle text otherwise (optional AI translation remains available for official Scryfall rulings).
