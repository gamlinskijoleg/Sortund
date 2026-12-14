# CI/CD

Overview of jobs and checks: `README.md`, Deployment.

- `scripts/detect-changes.py` picks the jobs; editing it or `workflows/pipeline.yml` rebuilds and
  redeploys everything.
- APK version: `1.0.<run number + 100>`, and that number is also the `versionCode`, so every build installs
  over the previous one. The release tag `android-vX.Y.Z` is parsed by the in-app updater
  (`apps/frontend/src/updates/release.ts`): keep its format.
- The APK signing key (secrets `ANDROID_KEYSTORE_*` / `ANDROID_KEY_*`) is permanent: phones refuse an
  update signed with another key.
- Dependency audit (`scripts/audit-deps.py`): fix findings by updating the dependency. An advisory with no
  fix goes into `AUDIT_IGNORE` in `pipeline.yml` with a comment why.
- Pin third-party actions that receive secrets to a release SHA.
