# PUBLISH-2. Only a provider-fetched pull-request verdict may be published

`melian publish` accepts only the verdict of a pull request. Its base and head must have been fetched from the provider, and its policy must have come from a revision. A verdict on a working tree or a range never reaches GitHub.

Why: A verdict built from local files would let the head judge itself in public.

Serves: [promise 15](../promises.md).
