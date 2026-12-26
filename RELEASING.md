# Versions and releases

1. **Raise the version number only when publishing a release.** Test builds keep the last released number, with a label in the branch name.
2. **Never use a number twice,** even if the build that had it was never released.
3. **One version in openHop catalogue review at a time.** A fix made for a review goes into `main` the same day.
4. **Feature releases raise the middle number** (the next free one is 0.10.0), fixes raise the last one. Test lines such as Chasqui stay off the normal numbers.

The number is kept in four places, and they must match: `pyproject.toml`, `openhop-plugin.json`, `share/openhop/plugins/hoptics.scope/openhop-plugin.json` and `hoptics_scope_service.py`. Then rebuild the page (`node build.mjs` in `frontend/`).

## Numbers already used

| Version | What it is |
| --- | --- |
| 0.8.11 | Released from the `release/0.8.11` branch: 0.8.10 plus the fixes from the catalogue review (openhop-plugin-catalogue PR 92). `main` also had an unreleased 0.8.11, the first Reach build. They are not the same. |
| 0.8.12 to 0.8.21 | Development builds on `main`, never released. Don't reuse them. |
| 0.8.22 | The newest features plus the 0.8.11 fixes. |
| 0.9.0 to 0.9.18 | Used by the Chasqui test line (0.9.3 was a pre-release; the branches here stop at 0.9.6). Don't reuse them. |
