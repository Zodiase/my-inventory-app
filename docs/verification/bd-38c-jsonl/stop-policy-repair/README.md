# Stop-policy repair

Independent review found that the HTTP handler can return internal_error after a completed mutation when unlock fails. A complete error body alone cannot establish rejection before a write.

The client now continues only explicit current-server pre-write rejection status/code pairs. Internal, unknown, malformed and inconsistent responses retain their parsed receipt and stop with exit75 before later lines. No retry, replacement request ID, rollback or API change.

The persisted-write/500 regression and unknown/inconsistent negatives failed against904b659 before repair (red.log); focused4 and full85 script tests pass after repair. Format, syntax and diff checks pass. Fixtures execute the actual bridge with synthetic Docker/fetch only. This evidence does not prove native Docker transport or Meteor throughput; separate disposable Docker proof remains required. No live inventory calls or household writes.
