# Publishing a preview

1. Update `plugin.json`, `package.json`, and the relevant documentation.
2. Run `npm run check` and `npm test`.
3. Commit and push the changes.
4. Create and push a tag matching the manifest, such as `v1.3.2`.

The tag-triggered workflow validates the version, runs the checks, packages
committed files, and publishes a community preview with SHA256SUMS.
Existing releases are not overwritten.

Keep the original author's attribution and license. Document compatibility
changes and distinguish offline checks from live validation. The ZIP remains
an unsigned community package.
