# EVAL-9. An unfinished verifier eval scores unjudged and the run continues

The verifier eval catches `verifierFailed` for each golden. It keeps the rendering that says not reviewed, scores it unjudged, and goes on. Any other error still stops the run.

Why: One unfinished judgement stopped the remaining five goldens.

Decided: not recorded

Serves: [promise 18](../promises.md).
